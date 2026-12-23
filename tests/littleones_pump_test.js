// Little Ones: the pump timer (massage, then expression).
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_pump_test.js [db] [port] [screenshot dir]
// Covers: defaults, both tones (and only on the starting phone), logging by itself with the exact length, adding amounts
// afterwards, Switch now, Done early and carrying on, reopening after it ended, a pump logged by hand without minutes.
const { chromium, devices } = require('playwright');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
const B = 'http://localhost:' + PORT + '/littleones/';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const shot = async (p, name) => { if (SS) await p.screenshot({ path: SS + '/' + name + '.png' }); };
const pumps = p => p.evaluate(() => Object.values(__lo.entries()).filter(x => x.k === 'pump').sort((a, b) => a.at - b.at));
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
const tones = p => p.evaluate(() => window.__tones.splice(0));
const spy = p => p.addInitScript(() => {
  window.__tones = [];
  const o = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (t) { window.__tones.push(this.frequency.value); return o.call(this, t); };
});
const open = async p => { await p.click('[data-act=log][data-m=pump]'); await p.waitForSelector('[data-pumpstart]'); };
const start = async (p, m, x) => { await open(p); await p.fill('dialog [name=tm]', String(m)); await p.fill('dialog [name=tx]', String(x)); await p.click('[data-pumpstart]'); await p.waitForSelector('#pump'); };

(async () => {
  const b = await chromium.launch();
  const a = await phone(b, devices, DB), c = await phone(b, devices, DB);
  const errs = []; for (const p of [a, c]) { await spy(p); p.on('pageerror', e => errs.push(e.message)); }
  await a.goto(B);
  await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben');
  await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]'); await a.click('dialog [type=submit]');
  await a.waitForSelector('[data-act=log][data-m=pump]');
  await c.goto(a.url()); await c.waitForSelector('[data-act=iam]'); await c.click('[data-act=iam][data-slot=b]');

  /* defaults, nonsense refused */
  await open(a);
  check(await a.inputValue('dialog [name=tm]') === '2' && await a.inputValue('dialog [name=tx]') === '15', 'starts at 2 and 15 minutes');
  await shot(a, 'pump-setup');
  await a.fill('dialog [name=tx]', '0'); await a.click('[data-pumpstart]');
  check(/Set massage/.test(await a.textContent('dialog .err')), 'needs expression minutes');
  await a.click('dialog [data-close]');

  /* a whole session: 6 s + 6 s */
  await start(a, 0.1, 0.1);
  check(/Massage/.test(await a.textContent('#pump h2')) && /^0:0[56]$/.test(await a.textContent('[data-pumpleft]')), 'counts massage down: ' + await a.textContent('[data-pumpleft]'));
  check(await a.isHidden('[data-pumpmute]'), 'sound is on after the Start tap');
  check(await until(async () => /Expression/.test(await a.textContent('#pump h2'))), 'moves on to expression');
  let t = await tones(a); check(t.length === 2, 'short tone at the switch: ' + t);
  check(await until(() => c.$('#pump')), 'the other phone shows it');
  check(await until(() => a.$('dialog')), 'asks how much at the end');
  t = await tones(a); check(t.length === 3, 'long tone at the end: ' + t);
  let l = await pumps(a);
  check(l.length === 1 && l[0].end - l[0].at === 12000, 'logged, exact length: ' + JSON.stringify(l));
  check(await until(async () => { const y = (await pumps(c))[0]; return y && y.end; }), 'logged on the other phone');
  check((await tones(c)).length === 0, 'no tones on the other phone');
  await a.fill('dialog [name=pl]', '2'); await a.fill('dialog [name=pr]', '2.5'); await shot(a, 'pump-logged'); await a.click('dialog [type=submit]');
  l = await pumps(a);
  check(l[0].end - l[0].at === 12000 && l[0].d.l === 2 && l[0].d.r === 2.5 && !l[0].d.exp, 'amounts added, length kept: ' + JSON.stringify(l[0]));
  check(/Pumped 4.5 oz/.test(await a.textContent('#view')), 'shown in the log');

  /* switch now, done early, carry on; times remembered */
  await start(a, 2, 15); await shot(a, 'pump-running');
  check(await until(() => c.$('#pump')), 'second one shows on the other phone');
  await c.click('[data-act=log][data-m=pump]');
  check(/already running/.test(await c.textContent('dialog')) && !(await c.$('[data-pumpstart]')), 'only one at a time');
  await c.click('dialog [data-close]');
  await a.click('[data-act=pump-switch]');
  check(/Expression/.test(await a.textContent('#pump h2')) && /^(15:00|14:5\d)$/.test(await a.textContent('[data-pumpleft]')), 'Switch now: ' + await a.textContent('[data-pumpleft]'));
  await a.emulateMedia({ colorScheme: 'dark' }); await shot(a, 'pump-dark'); await a.emulateMedia({ colorScheme: 'light' });
  await a.waitForTimeout(1500);
  check((await tones(a)).length === 0, 'no tone after switching by hand');
  await a.click('[data-act=pump-done]'); await a.waitForSelector('dialog');
  check(!!(await pumps(a))[1].end && !(await a.$('#pump')), 'Done logs it');
  await a.click('[data-pumpback]');
  check(!(await pumps(a))[1].end && !!(await a.$('#pump')), 'keep pumping carries on');
  await a.click('[data-act=pump-done]'); await a.click('dialog [data-close]');
  l = await pumps(a); check(!!l[1].end && l[1].d.l == null, 'logged without an amount');
  await a.click('[data-act=entry][data-id="' + l[1].id + '"]'); await a.click('dialog [type=submit]');
  check((await pumps(a))[1].end === l[1].end, 'saving a very short one keeps its end');

  /* the page was closed when it ended: logged with the planned end, no late tone */
  await start(a, 0, 0.1);
  check(/Expression/.test(await a.textContent('#pump h2')), 'no massage goes straight to expression');
  const id = (await pumps(a))[2].id;
  await a.evaluate(i => { const x = __lo.entries()[i]; x.at -= 10 * 60e3; __lo.put(x); }, id);
  await tones(a);
  check(await until(() => a.$('dialog')), 'asks how much when back');
  l = (await pumps(a)).find(x => x.id === id); check(l.end - l.at === 6000 && (await tones(a)).length === 0, 'planned end, no late tone');
  await a.click('dialog [data-close]');

  /* by hand, no minutes: not a running timer */
  await open(a); await a.fill('dialog [name=pl]', '3'); await a.click('dialog [type=submit]');
  l = await pumps(a); check(l.length === 4 && l.filter(x => x.end == null && x.d.l === 3).length === 1 && !(await a.$('#pump')), 'logged by hand is not a timer');
  await open(a); check(await a.inputValue('dialog [name=tx]') === '0.1', 'last times remembered');

  check(!errs.length, 'page errors: ' + errs);
  console.log(pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})();
