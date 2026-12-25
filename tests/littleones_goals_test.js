// Little Ones: Today so far (totals, bars and daily targets).
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_goals_test.js [db] [port] [screenshot dir]
// Covers: automatic targets by age, weight and feeding; totals and bars; own numbers, 0 = none, hiding them, on both phones; ml.
const { chromium, devices } = require('playwright');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const shot = async (p, sel, n) => { if (SS) await (await p.$(sel)).screenshot({ path: SS + '/' + n + '.png' }); };
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
const D = 864e5;
(async () => {
  const b = await chromium.launch(), a = await phone(b, devices, DB), c = await phone(b, devices, DB), errs = [];
  for (const p of [a, c]) { p.setDefaultTimeout(8000); p.on('pageerror', e => errs.push(e.message)); }
  await a.goto('http://localhost:' + PORT + '/littleones/');
  await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben'); await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]'); await a.fill('dialog [name=lb]', '8'); await a.fill('dialog [name=oz]', '0'); await a.click('dialog [type=submit]');
  await a.waitForSelector('#progress'); await c.goto(a.url()); await c.click('[data-act=iam][data-slot=b]');
  const born = await a.evaluate(() => __lo.state().lo.born);
  const auto = d => a.evaluate(t => __lo.autoGoals(t), born + (d - 0.5) * D);          // the middle of day d
  let g = await auto(1); check(g.g.wet === 1 && !g.g.milk && g.g.feeds === 8 && g.g.sleep === 14, 'day 1: ' + JSON.stringify(g));
  g = await auto(3); check(g.g.wet === 3 && !g.g.milk, 'day 3');
  g = await auto(5); check(g.g.wet === 6 && Math.abs(g.g.milk / 29.5735 - 20) < 0.1 && !g.g.dirty && !g.g.tummy && !g.g.pump, 'day 5, 8 lb: 20 oz: ' + JSON.stringify(g));
  g = await auto(60); check(g.g.feeds === 6 && g.g.tummy === 30, '2 months'); g = await auto(200); check(!g.g.milk && !g.g.feeds && g.g.sleep === 12, 'after 6 months');
  // all moved to today: baby is 9 days old
  const put = l => a.evaluate(l => l.forEach(x => __lo.put(x)), l), now = Date.now();
  await a.evaluate(t => { const x = Object.values(__lo.entries()).find(x => x.k === 'growth'); x.at = t; __lo.put(x); }, now - 8.5 * D);
  await a.click('[data-act=menu]'); await a.click('[data-m=born]');
  await a.fill('dialog [name=born]', new Date(now - 8.5 * D - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16)); await a.click('dialog [type=submit]');
  const T = now - 1000;
  await put([{ id: 'bott1', k: 'bottle', at: T, d: { amt: 3, unit: 'oz', milk: 'formula' } }, { id: 'bott2', k: 'bottle', at: T, d: { amt: 60, unit: 'ml', milk: 'breast' } },
    { id: 'diap1', k: 'diaper', at: T, d: { wet: 1, dirty: 1 } }, { id: 'diap2', k: 'diaper', at: T, d: { wet: 1 } }, { id: 'pump1', k: 'pump', at: T, d: { l: 2, r: 1.5, unit: 'oz' } }]);
  const txt = () => a.textContent('#progress');
  let s = await txt();
  check(/Fed5 ozMilk \(oz\)5 \/ 20Feeds2 \/ 8/.test(s), 'fed: ' + s); check(/Diapers2Wet2 \/ 6Dirty1 \/ 3/.test(s), 'diapers: ' + s);
  check(/Pumped3.5 oz/.test(s) && !/Pumped3.5 ozTarget/.test(s) && /Sleep0mTarget0m \/ 14h/.test(s), 'pumped has no target, sleep has: ' + s);
  check(await a.evaluate(() => document.querySelector('#progress .gb i').style.width) === '25%', 'bar at a quarter');
  await shot(a, '#progress', 'goals');
  await a.click('[data-act=goals]'); check(/From 8 lb/.test(await a.textContent('dialog')) && await a.getAttribute('dialog [name=milk]', 'placeholder') === 'Automatic: 20', 'says where it comes from');
  await a.waitForTimeout(300); if (SS) await a.screenshot({ path: SS + '/goals-dlg.png' });
  await a.fill('dialog [name=milk]', '4.5'); await a.fill('dialog [name=pump]', '10'); await a.fill('dialog [name=dirty]', '0'); await a.click('dialog [type=submit]');
  s = await txt(); check(/5 \/ 4.5 ✓/.test(s) && /3.5 \/ 10/.test(s) && /Dirty1Y/.test(s), 'own numbers: ' + s);
  check(await until(async () => /5 \/ 4.5 ✓/.test(await c.textContent('#progress'))), 'shared with the other phone');
  await a.click('[data-act=goals]'); check(await a.inputValue('dialog [name=milk]') === '4.5' && await a.inputValue('dialog [name=dirty]') === '0', 'shown again when editing');
  await a.fill('dialog [name=milk]', ''); await a.fill('dialog [name=sleep]', '30'); await a.click('dialog [type=submit]'); check(/Check the numbers/.test(await a.textContent('dialog .err')), '30 hours of sleep refused');
  await a.fill('dialog [name=sleep]', ''); await a.click('dialog [type=submit]'); check(/5 \/ 20/.test(await txt()), 'empty goes back to automatic');
  await put([{ id: 'feed1', k: 'feed', at: T, end: T + 600e3, d: { l: 600, r: 0, last: 'L' } }]);
  s = await txt(); check(!/Milk/.test(s) && /Fed5 ozFeeds3 \/ 8At the breast10m/.test(s), 'no milk target while nursing: ' + s);
  await a.click('[data-act=goals]'); await a.uncheck('dialog [name=on]'); await a.click('dialog [type=submit]'); check(!(await a.$('#progress .gb')) && /Wet2/.test(await txt()), 'targets off, totals stay');
  await a.click('[data-act=goals]'); await a.check('dialog [name=on]'); await a.click('dialog [type=submit]');
  await a.click('.tabs [data-v=charts]'); await a.waitForSelector('svg.chart');
  const card = t => a.locator('section.card', { has: a.locator('h2', { hasText: t }) });
  check(/oz per day/.test(await card('Pumped').textContent()) && /Nothing logged yet/.test(await card('Tummy time').textContent()), 'pumped chart, and tummy time before any is logged');
  const bars = card('Pumped').locator('svg.chart [data-tip]'); check(await bars.count() > 0, 'pumped bars can be tapped');
  if (await bars.count()) { await bars.last().click({ force: true }); const tip = await card('Pumped').locator('.ctip').textContent(); check(/3.5 oz in 1 session/.test(tip), 'day total: ' + tip); }
  await card('Pumped').scrollIntoViewIfNeeded(); if (SS) await a.screenshot({ path: SS + '/pumpchart.png' });
  await a.click('.tabs [data-v=today]');
  await a.emulateMedia({ colorScheme: 'dark' }); await a.setViewportSize({ width: 360, height: 740 }); await shot(a, '#progress', 'goals-dark');
  check(await a.evaluate(() => document.documentElement.scrollWidth) <= 360, 'fits 360px'); check(!errs.length, 'page errors: ' + errs);
  console.log(pass + ' passed, ' + fail + ' failed'); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e.message); process.exit(1); });
