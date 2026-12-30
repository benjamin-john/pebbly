// Little Ones: the History filter (which kinds "Every entry" shows).
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_filter_test.js [db] [port] [screenshot dir]
const { chromium, devices } = require('playwright');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
(async () => {
  const b = await chromium.launch(), a = await phone(b, devices, DB), errs = [];
  a.on('pageerror', e => errs.push(e.message));
  await a.goto('http://localhost:' + PORT + '/littleones/'); await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben'); await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]'); await a.click('dialog [type=submit]'); await a.waitForSelector('[data-act=feed]');
  await a.evaluate(() => {
    const D = 86400e3, t = new Date(); t.setHours(0, 0, 5, 0); const n = t.getTime(); let i = 0;
    const p = (k, at, d, end) => __lo.put(Object.assign({ id: 'test' + (i++), k, at, d }, end ? { end } : {}));
    for (let q = 0; q < 3; q++) { p('diaper', n - q * D, { wet: true }); p('bottle', n - q * D + 1, { amt: 3, unit: 'oz', milk: 'formula' }); }
    p('feed', n + 2, { l: 300, r: 0 }, n + 300002); p('feed', n - 2 * D + 2, { l: 600, r: 0 }, n - 2 * D + 600002);
  });
  // born today hides earlier days: move the birth back
  await a.click('[data-act=menu]'); await a.click('[data-m=born]');
  const back = new Date(Date.now() - 5 * 86400e3 - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
  await a.fill('dialog input[type=datetime-local]', back); await a.click('dialog [type=submit]');
  await a.click('[data-act=tab][data-v=history]');
  const days = () => a.$$eval('details.day', l => l.map(x => [x.open, x.querySelectorAll('.tl li').length]));
  let d = await days(); check(d.length >= 5 && d[0][0] && d[0][1] === 3, 'everything at first: ' + JSON.stringify(d));
  check(/Showing everything/.test(await a.textContent('#hfilter')) && !(await a.$('[data-hkind]')), 'folded');
  await a.click('[data-act=hist-fold]'); check((await a.$$('[data-hkind]:checked')).length === 14, 'all ticked');
  await a.click('[data-act=hist-none]');
  check((await a.$$('[data-hkind]:checked')).length === 0 && !(await days()).length && /at least one type/.test(await a.textContent('#view')), 'uncheck all');
  await a.click('label:has([data-hkind=feed])');
  d = await days(); check(d.length === 2 && d.every(x => x[1] === 1) && /Breastfeeding only/.test(await a.textContent('#hfilter')), 'only breastfeeds, only days with some: ' + JSON.stringify(d));
  await a.click('details.day:nth-of-type(2) summary'); await a.click('label:has([data-hkind=bottle])');
  d = await days(); check(d.length === 3 && d.filter(x => x[0]).length === 2, 'opened days stay open: ' + JSON.stringify(d));
  if (SS) { await a.locator('#hfilter').scrollIntoViewIfNeeded(); await a.evaluate(() => scrollTo(0, document.querySelector('#hfilter').offsetTop - 60)); await a.screenshot({ path: SS + '/filter.png' }); await a.emulateMedia({ colorScheme: 'dark' }); await a.screenshot({ path: SS + '/filter-dark.png' }); }
  await a.setViewportSize({ width: 360, height: 740 }); check(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 360px');
  await a.reload(); await a.waitForSelector('#hfilter'); check(/Breastfeeding, Bottles only/.test(await a.textContent('#hfilter')), 'remembered');
  await a.click('[data-act=hist-fold]'); await a.click('[data-act=hist-none]'); await a.click('label:has([data-hkind=temp])');
  check(/None of these in the last 7 days/.test(await a.textContent('#view')), 'none found');
  await a.click('[data-act=hist-all]'); check((await days())[0][1] === 3 && /Showing everything/.test(await a.textContent('#hfilter')), 'check all');
  check(!errs.length, 'page errors: ' + errs);
  console.log(pass + ' passed, ' + fail + ' failed'); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
