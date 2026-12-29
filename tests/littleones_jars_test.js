// Little Ones: milk containers (which one a pump went in, which to use first, when milk goes bad, washing).
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_jars_test.js [db] [port] [screenshot dir]
const { chromium, devices } = require('playwright');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
const B = 'http://localhost:' + PORT + '/littleones/', H = 3600e3;
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const shot = async (p, name) => { if (SS) await p.screenshot({ path: SS + '/' + name + '.png' }); };
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
const ids = p => p.evaluate(() => { const j = __lo.state().lo.jars, o = {}; Object.keys(j).forEach(k => o[j[k].n] = k); return o; });
const info = (p, n) => p.evaluate(n => { const j = __lo.state().lo.jars; return __lo.jarInfo(Object.keys(j).find(k => j[k].n === n)); }, n);
const chip = (box, n) => `dialog [data-jars=${box}] .chip:has(b:text-is("Container ${n}"))`;
const pump = async (p, n, amt, wash) => {
  await p.click('[data-act=log][data-m=pump]'); await p.fill('dialog [name=pl]', String(amt)); await p.click(chip('pump', n));
  if (wash) await p.check('dialog [name=washed]'); await p.click('dialog [type=submit]');
};
const age = (p, n, h) => p.evaluate(([n, h]) => { const j = __lo.state().lo.jars, id = Object.keys(j).find(k => j[k].n === n); const x = Object.values(__lo.entries()).filter(e => e.d.jar === id && e.d.fill === j[id].f).pop(); x.at = Date.now() - h * 3600e3; delete x.end; __lo.put(x); }, [n, h]);
const bottle = async p => { await p.click('[data-act=feed]'); await p.click('dialog .seg label:has([value=bottle])'); };
const picked = p => p.$$eval('dialog [data-jars=bottle] .chip[aria-pressed=true] b', l => l.map(x => x.textContent));
const hint = p => p.textContent('dialog [data-jarhint]');

(async () => {
  const b = await chromium.launch();
  const a = await phone(b, devices, DB), c = await phone(b, devices, DB);
  const errs = []; for (const p of [a, c]) p.on('pageerror', e => errs.push(e.message));
  await a.goto(B); await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben'); await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]'); await a.click('dialog [type=submit]'); await a.waitForSelector('[data-act=log][data-m=pump]');
  await c.goto(a.url()); await c.waitForSelector('[data-act=iam]'); await c.click('[data-act=iam][data-slot=b]');
  check(!(await a.$('#jars')), 'nothing on Today until set up');

  /* set up from the pump form, keeping what was typed */
  await a.click('[data-act=log][data-m=pump]'); await a.fill('dialog [name=pl]', '3');
  await a.click('[data-jarsetup]'); check((await a.$$('.jarrow')).length === 4, 'starts with 4');
  await shot(a, 'jars-setup');
  await a.fill('.jarrow:nth-child(2) input', '1'); await a.click('dialog:last-of-type [type=submit]');
  check(/labeled 1/.test(await a.textContent('dialog:last-of-type .err')), 'same label twice refused');
  await a.fill('.jarrow:nth-child(2) input', '2'); await a.click('dialog:last-of-type [type=submit]');
  await a.waitForSelector(chip('pump', 4)); check(await a.inputValue('dialog [name=pl]') === '3', 'typed amount kept');
  await a.click(chip('pump', 1)); await shot(a, 'jars-pump'); await a.click('dialog [type=submit]');
  let i = await info(a, '1'); check(i.state === 'good' && i.left === 3 && Math.abs(i.by - i.from - 96 * H) < 1, 'in container 1, good for 4 days');
  check(/→ Container 1/.test(await a.textContent('#view')), 'log says where');
  await pump(a, 2, 2); await age(a, '2', 60);
  check(/Use Container 2 first/.test(await a.textContent('#jars')), 'oldest first');
  check(await until(async () => /Use Container 2 first/.test(await c.textContent('#view'))), 'other phone sees it');

  /* topping up keeps the oldest time */
  await a.click('[data-act=log][data-m=pump]'); await a.click(chip('pump', 2));
  check(/Chill the new milk/.test(await a.textContent('dialog [data-jars=pump]')), 'says how adding works');
  await a.fill('dialog [name=pl]', '1'); await a.click('dialog [type=submit]');
  const j2 = await info(a, '2'); check(j2.left === 3 && Date.now() - j2.from > 59 * H, 'counts from the oldest');

  /* bottle: suggests, spreads over two, poured more than drunk */
  await bottle(a); check((await picked(a)).join() === 'Container 2', 'suggests 2: ' + await picked(a));
  await a.fill('dialog [name=amt]', '4');
  check((await picked(a)).length === 2 && /3 oz from Container 2, then 1 oz from Container 1/.test(await hint(a)), 'spreads: ' + await hint(a));
  await shot(a, 'jars-bottle');
  await a.click('dialog .seg label:has([value=formula])'); check(await a.isHidden('dialog [data-jars=bottle]'), 'not for formula');
  await a.click('dialog .seg label:has([name=milk][value=breast])');
  await a.fill('dialog [name=amt]', '1'); await a.fill('dialog [name=pour]', '2'); await a.click('dialog [type=submit]');
  check((await info(a, '2')).left === 1, 'poured amount comes out');
  const day = await a.evaluate(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return __lo.totals(d.getTime()).bottle; }); check(day === 1, 'baby only drank 1');
  const bid = await a.evaluate(() => Object.values(__lo.entries()).find(x => x.k === 'bottle').id);
  await a.click(`[data-act=entry][data-id="${bid}"]`); check(await a.inputValue('dialog [name=pour]') === '2' && (await picked(a)).join() === 'Container 2', 'edit shows them');
  await a.fill('dialog [name=pour]', '3'); await a.click('dialog [type=submit]');
  check((await info(a, '2')).state === 'used', 'used up after the edit');
  await a.evaluate(id => __lo.remove(id), bid); check((await info(a, '2')).left === 3, 'deleting the bottle puts it back');

  /* gone bad */
  await a.evaluate(() => Object.values(__lo.entries()).filter(x => x.d.jar).sort((x, y) => x.at - y.at).slice(0, 1).forEach(x => { x.at = Date.now() - 101.5 * 3600e3; __lo.put(x); }));
  check(/Toss this milk/.test(await a.textContent('#jarsbad')) && /Container 2/.test(await a.textContent('#jarsbad')) && /went bad 5h 30m ago/.test(await a.textContent('#jarsbad')), 'red card: ' + await a.textContent('#jarsbad'));
  await a.click('[data-act=jars-fold]'); await a.evaluate(() => window.scrollTo(0, 0)); await shot(a, 'jars-bad');
  await a.locator('#jars').scrollIntoViewIfNeeded(); await shot(a, 'jars-card');
  await a.emulateMedia({ colorScheme: 'dark' }); await a.evaluate(() => window.scrollTo(0, 0)); await shot(a, 'jars-dark'); await a.emulateMedia({ colorScheme: 'light' });
  await bottle(a); check((await picked(a)).join() === 'Container 1', 'never suggests bad milk');
  await a.click(chip('bottle', 2)); check(/has gone bad/.test(await hint(a)), 'warns when picked'); await a.click('dialog [data-close]');
  await a.click('[data-act=log][data-m=pump]'); await a.fill('dialog [name=pl]', '2'); await a.click(chip('pump', 2)); await a.click('dialog [type=submit]');
  check(/gone bad/.test(await a.textContent('dialog .err')), 'can’t add to bad milk');
  await a.check('dialog [name=washed]'); await a.click('dialog [type=submit]');
  i = await info(a, '2'); check(i.state === 'good' && i.left === 2 && Date.now() - i.from < H && !(await a.$('#jarsbad')), 'washed first: starts fresh');

  /* wash, undo, the detail sheet, the other phone */
  await a.click('#jars [data-act=jar-open]'); await shot(a, 'jars-sheet'); await a.click('[data-wash]');
  check((await info(a, '1')).state === 'empty', 'washed'); await a.click('[data-undo]'); check((await info(a, '1')).left === 3, 'undo brings it back');
  await bottle(a); await a.click(chip('bottle', 2)).catch(() => {}); await a.click('dialog [data-close]');
  await bottle(a); await a.fill('dialog [name=amt]', '9'); check(/more than what’s logged in them \(5 oz\)/.test(await hint(a)), 'too much: ' + await hint(a)); await a.click('dialog [data-close]');
  await bottle(a); await a.fill('dialog [name=amt]', '3'); for (const n of await picked(a)) await a.click(`dialog [data-jars=bottle] .chip:has(b:text-is("${n}"))`);
  check(/Nothing picked/.test(await hint(a)), 'can pick none'); await a.click(chip('bottle', 1)); await a.click('dialog [type=submit]');
  check((await info(a, '1')).state === 'used' && await a.isVisible('#jars [data-act=jar-wash]'), 'used up, asks for a wash');
  check(await until(async () => (await info(c, '1')).state === 'used'), 'other phone agrees');
  await c.click('[data-act=jars-fold]'); await c.click('#jars [data-act=jar-wash]');
  check(await until(async () => (await info(a, '1')).state === 'empty'), 'washed on the other phone');

  /* no amount logged; removing; export */
  await a.click('[data-act=log][data-m=pump]'); await a.fill('dialog [name=pm]', '10'); await a.click(chip('pump', 3)); await a.click('dialog [type=submit]');
  check((await info(a, '3')).left === null && /amount not logged/.test(await a.textContent('#jars')), 'amount unknown is fine');
  await a.click('[data-act=menu]'); await a.click('[data-m=jars]'); await a.click('.jarrow:nth-child(3) [data-rm]'); await a.click('dialog [type=submit]');
  check(Object.keys(await ids(a)).join('') .split('').sort().join('') === '124', 'removed one');
  check(/Container 2/.test(await a.evaluate(() => __lo.exportCsvs().find(f => f[0] === 'feeds.csv')[1])), 'in the export');
  check(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
  check(!errs.length, 'page errors: ' + errs);
  console.log(pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
