// Little Ones: "Did baby wake up?" after logging something while the sleep timer runs, and the breastfeeding clock pausing.
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_sleep_test.js [db] [port] [screenshot dir]
// Covers: ends at the logged time, Still asleep changes nothing (and gives the Undo back), every kind that asks and the ones
// that don't, not for entries before the sleep or edits, the other phone ending it first; top feed clock = left + right.
const { chromium, devices } = require('playwright');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
const B = 'http://localhost:' + PORT + '/littleones/', MIN = 60000;
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const shot = async (p, name) => { if (SS) await p.screenshot({ path: SS + '/' + name + '.png' }); };
const ents = (p, k) => p.evaluate(k => Object.values(__lo.entries()).filter(x => x.k === k).sort((a, b) => a.at - b.at), k);
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
const secs = t => t.trim().split(':').reduce((a, v) => a * 60 + Number(v), 0);

(async () => {
  const b = await chromium.launch();
  const a = await phone(b, devices, DB), c = await phone(b, devices, DB);
  const errs = []; for (const p of [a, c]) p.on('pageerror', e => errs.push(e.message));
  await a.goto(B);
  await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben');
  await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]'); await a.fill('dialog [name=baby]', 'June'); await a.click('dialog [type=submit]');
  await a.waitForSelector('[data-act=diaper]');
  const asks = () => a.isVisible('#askwoke');
  const asleep = async (id, mins) => { await a.evaluate(([id, at]) => __lo.put({ id, k: 'sleep', at, d: {} }), [id, Date.now() - mins * MIN]); };
  const sleep = async id => (await ents(a, 'sleep')).find(x => x.id === id);

  /* ---- ends at the logged time */
  await a.click('[data-act=diaper]'); await a.click('dialog [data-dp=wet]');
  check(!await asks(), 'no question when nobody is asleep');
  await asleep('sleepone1', 90);
  await a.click('[data-act=diaper]'); await a.click('dialog [data-ago="15"]'); await a.click('dialog [data-dp=wet]');
  check(await asks() && (await a.textContent('#askwoke')).includes('Did June wake up?'), 'asks after a diaper');
  await shot(a, 'askwoke');
  await a.emulateMedia({ colorScheme: 'dark' }); await shot(a, 'askwoke-dark'); await a.emulateMedia({ colorScheme: 'light' });
  await a.click('[data-woke]');
  const dp = (await ents(a, 'diaper')).find(x => x.at < Date.now() - 10 * MIN);
  check((await sleep('sleepone1')).end === dp.at, 'sleep ended at the diaper’s time');
  check((await a.textContent('#toast')).includes('Slept 1 h 15 min'), 'says how long: ' + await a.textContent('#toast'));
  await a.click('#toast [data-undo]');
  check((await sleep('sleepone1')).end == null && (await ents(a, 'diaper')).length === 2, 'undo starts the sleep again, keeps the diaper');

  /* ---- still asleep; the entry's own Undo comes back */
  await a.click('[data-act=diaper]'); await a.click('dialog [data-dp=dirty]');
  await a.click('#askwoke .btn[data-close]');
  check((await sleep('sleepone1')).end == null && (await ents(a, 'diaper')).length === 3, 'still asleep: nothing changed, diaper saved');
  await a.waitForSelector('#toast.show [data-undo]'); await a.click('#toast [data-undo]');
  check((await ents(a, 'diaper')).length === 2, 'the diaper can still be undone');

  /* ---- not before the sleep, not for edits */
  await a.evaluate(() => __lo.remove('sleepone1')); await asleep('sleeptwo2', 20);
  await a.click('[data-act=diaper]'); await a.click('dialog [data-ago="30"]'); await a.click('dialog [data-dp=wet]');
  check(!await asks(), 'not for one before the sleep started');
  await a.click('#view .tl li:has-text("Diaper") [data-act=entry]'); await a.click('dialog [type=submit]');
  check(!await asks(), 'not when editing');

  /* ---- every other kind */
  const still = async m => { check(await asks(), 'asks after ' + m); if (await asks()) await a.click('#askwoke .btn[data-close]'); };
  await a.click('[data-act=feed]'); await a.click('dialog .seg span:has-text("Bottle")'); await a.click('dialog [data-amt="3"]'); await a.click('dialog [type=submit]'); await still('bottle');
  await a.click('[data-act=log][data-m=solids]'); await a.fill('dialog [name=foods]', 'Banana'); await a.click('dialog [type=submit]'); await still('solids');
  await a.click('[data-act=log][data-m=bath]'); await a.click('dialog [type=submit]'); await still('bath');
  await a.click('[data-act=log][data-m=potty]'); await a.click('dialog [data-pt=pee]'); await still('potty');
  await a.click('[data-act=log][data-m=tummy]'); await a.click('dialog [data-now]'); await still('tummy time');
  await a.click('[data-act=tummy-done]');
  await a.click('[data-act=log][data-m=note]'); await a.fill('dialog [name=t]', 'Hello'); await a.click('dialog [type=submit]');
  check(!await asks(), 'not after a note');
  await a.click('[data-act=log][data-m=pump]'); await a.fill('dialog [name=pl]', '2'); await a.click('dialog [type=submit]');
  check(!await asks(), 'not after pumping');

  /* ---- the feed form asks for the start */
  const label = () => a.evaluate(() => [...document.querySelectorAll('dialog [data-when] .lbl, dialog .hint')].filter(e => e.offsetParent).map(e => e.textContent).join(' | '));
  await a.click('[data-act=feed]'); await a.click('dialog .seg span:has-text("Bottle")');
  check(/When did the feeding start\?.*not the end/.test(await label()), 'bottle asks for the start: ' + await label());
  await shot(a, 'bottle-when'); await a.emulateMedia({ colorScheme: 'dark' }); await shot(a, 'bottle-when-dark'); await a.emulateMedia({ colorScheme: 'light' });
  await a.click('dialog .seg span:has-text("Pump")');
  check((await label()).includes('When did pumping start?') && !(await label()).includes('feeding start'), 'pump has its own wording: ' + await label());
  await a.click('dialog .seg span:has-text("Breast")'); await a.click('dialog summary');
  check(/When did the feeding start\?/.test(await label()), 'breast too: ' + await label());
  await shot(a, 'breast-when');
  await a.click('dialog [data-close]');
  await a.click('#view .tl li:has-text("Bottle") [data-act=entry]');
  check(/When did the feeding start\?/.test(await label()), 'and when editing');
  await a.click('dialog [data-close]');

  /* ---- a feed already over: its start, not its end */
  await a.click('[data-act=feed]'); await a.click('dialog .seg span:has-text("Breast")'); await a.click('dialog summary');
  await a.fill('dialog [name=ml]', '5'); await a.click('dialog [data-t=breast] [data-ago="15"]'); await a.click('dialog [type=submit]');
  await a.click('[data-woke]');
  check((await sleep('sleeptwo2')).end === (await ents(a, 'feed'))[0].at, 'ended when the feed started');

  /* ---- breastfeeding timer: asks at the start; the other phone ends the sleep first */
  await c.goto(a.url()); await c.waitForSelector('[data-act=iam][data-slot=b]'); await c.click('[data-act=iam][data-slot=b]');
  await asleep('sleeptre3', 5);
  await c.waitForSelector('.run [data-act=wake]');
  await a.click('[data-act=feed]'); await a.click('dialog [data-start=L]');
  check(await asks(), 'asks when the feed timer starts');
  await c.click('.run [data-act=wake]');
  await until(async () => (await sleep('sleeptre3')).end);
  const end = (await sleep('sleeptre3')).end;
  await a.click('[data-woke]');
  check((await sleep('sleeptre3')).end === end, 'the other phone’s wake time stays');

  /* ---- the top clock is left + right and stops while paused */
  const top = async p => secs(await (p || a).textContent('.run .clock')), side = async s => secs(await a.textContent('.side[data-side=' + s + '] [data-clock]'));
  await a.waitForTimeout(2200);
  check(await top() >= 2, 'clock runs');
  await a.click('.side[data-side=L]');
  const t1 = await top(); await a.waitForTimeout(2500);
  check(await top() === t1 && await side('L') === t1, 'paused: top clock stops, equals the left');
  check((await a.textContent('.run')).includes('Feeding paused') && (await a.textContent('.side[data-side=L]')).includes('resume'), 'says paused');
  await shot(a, 'feed-paused');
  check(await until(async () => (await c.textContent('.run')).includes('paused') && await top(c) === t1), 'paused on the other phone too');
  await a.click('.side[data-side=R]'); await a.waitForTimeout(3300);   // clocks repaint once a second
  const n = await a.evaluate(() => ['.run .clock', '.side[data-side=L] [data-clock]', '.side[data-side=R] [data-clock]'].map(q => document.querySelector(q).textContent)), [tp, l, r] = n.map(secs);
  check(l === t1 && r >= 2 && tp === l + r, 'carries on with the right side: ' + n);
  await a.click('[data-act=feed-done]');
  check(!await asks(), 'not asked again at the end');
  check(!errs.length, 'no page errors: ' + errs.join('; '));
  console.log(pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.log('ERROR', e); process.exit(1); });
