// Little Ones: time between feeds in History and Today’s log (bars, hours, daily summary).
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_gaps_test.js [db] [port] [screenshot dir]
const { chromium, devices } = require('playwright');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
(async () => {
  const b = await chromium.launch(), a = await phone(b, devices, DB), errs = [];
  a.setDefaultTimeout(8000); a.on('pageerror', e => errs.push(e.message));
  await a.goto('http://localhost:' + PORT + '/littleones/'); await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben'); await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]');
  await a.fill('dialog input[type=datetime-local]', new Date(Date.now() - 6 * 864e5 - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16)); await a.click('dialog [type=submit]');
  await a.click('[data-act=tab][data-v=history]');
  check(!(await a.$('.gapkey')), 'nothing without feeds');
  // yesterday (so every time is in the past), plus one feed late the day before and one five days ago
  await a.evaluate(() => {
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 1); const n = d.getTime(), at = (h, m) => n + (h * 60 + m) * 6e4;
    const p = (id, k, t, dd, len) => __lo.put(Object.assign({ id, k, at: t, d: dd }, len ? { end: t + len * 6e4 } : {}));
    const bot = { amt: 3, unit: 'oz', milk: 'formula' }, br = { l: 720, r: 600 };
    p('longago', 'bottle', n - 4 * 864e5, bot); p('daybefore', 'bottle', at(-1, 0), bot); p('lateday', 'diaper', at(-1, 30), { wet: true });
    p('feed1', 'feed', at(1, 50), br, 22); p('dirty1', 'diaper', at(6, 50), { wet: true, dirty: true }); p('feed2', 'bottle', at(6, 55), bot);
    p('sleep1', 'sleep', at(9, 40), {}, 65); p('feed3', 'feed', at(11, 0), br, 22); p('wet1', 'diaper', at(13, 25), { wet: true }); p('feed4', 'bottle', at(14, 30), bot);
    p('after1', 'diaper', at(15, 0), { wet: true });
  });
  await a.$$eval('details.day', l => l.forEach(x => x.open = true));
  const r = await a.$$eval('details.day .tl button', l => Object.fromEntries(l.map(x => [x.dataset.id, [x.parentNode.className.split(' ')[0], (x.querySelector('.gappill') || {}).textContent || '', x.textContent]])));
  const is = (id, lvl, t) => check(r[id][0] === (lvl && 'gap-' + lvl) && r[id][1] === t, id + ': ' + r[id]);
  is('feed1', 'g', '2h 50m'); is('feed2', 'r', '5h 05m'); is('feed3', 'o', '4h 05m'); is('feed4', 'g', '3h 30m');
  is('dirty1', 'r', ''); is('sleep1', 'o', ''); is('wet1', 'g', ''); is('after1', '', ''); is('lateday', 'g', '');
  is('longago', '', ''); is('daybefore', '', '');
  const pos = await (await a.waitForFunction(() => { const x = document.querySelector('[data-id=feed3]'); if (!x || !x.getBoundingClientRect().height) return null; const q = s => { const r = x.querySelector(s).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); }; return { t: q('.t'), g: q('.gappill'), i: q('.i'), w: q('.w'), name: x.querySelector('.w').textContent, open: x.closest('details').open }; })).jsonValue();   // a day just opened or redrawn is laid out a moment later
  check(pos.name === 'Amy' && pos.g[2] <= pos.i[0] && pos.g[3] <= pos.t[3] + 1 && pos.g[1] > pos.t[1] + 10 && pos.w[0] > pos.i[2], 'hours under the time, name on the right: ' + JSON.stringify(pos));
  const sums = await a.$$eval('.gapsum', l => l.map(x => x.textContent));
  check(sums.length === 1 && /average 3h 52m · longest 5h 05m/.test(sums[0]), 'summary: ' + sums);
  check(/up to 3h 30m.*up to 4h 30m.*longer/.test(await a.textContent('.gapkey')), 'key');
  if (SS) for (const s of ['light', 'dark']) { await a.emulateMedia({ colorScheme: s }); await a.evaluate(() => scrollTo(0, document.querySelector('#hfilter').getBoundingClientRect().top + scrollY - 20)); await a.screenshot({ path: SS + '/gaps-' + s + '.png' }); }
  await a.setViewportSize({ width: 360, height: 740 }); check(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'fits 360px');
  /* filter: bottles hidden still count as feeds; no feeds, no bars */
  await a.click('[data-act=hist-fold]'); await a.click('label:has([data-hkind=bottle])');
  check(await a.textContent('[data-id=feed3] .gappill') === '4h 05m', 'hidden bottles still count');
  await a.click('label:has([data-hkind=feed])');
  check(!(await a.$('.gapkey')) && !(await a.$('.gapsum')) && !(await a.$('li[class^=gap-]')), 'no feeds showing, no bars');
  await a.click('[data-act=hist-all]');
  /* follows How often */
  await a.click('[data-act=tab][data-v=today]'); await a.click('[data-act=remind]');
  const ev = await a.$('dialog [name=every]'); const tag = await ev.evaluate(e => e.tagName + ' ' + e.type);
  if (/radio/.test(tag)) await a.click('dialog [name=every][value="2"] + span'); else if (/SELECT/.test(tag)) await a.selectOption('dialog [name=every]', '2'); else await a.fill('dialog [name=every]', '2');
  await a.click('dialog [type=submit]'); await a.click('[data-act=tab][data-v=history]');
  check(/up to 2h 30m/.test(await a.textContent('.gapkey')) && await a.$eval('[data-id=feed1]', x => x.parentNode.classList.contains('gap-o')), 'follows the How often setting');
  /* Today's log: the first feed today counts from yesterday's last one */
  await a.click('[data-act=tab][data-v=today]'); check(!(await a.$('.gapkey')) && !(await a.$('.gapsum')), 'Today: nothing before a feed');
  const want = await a.evaluate(() => {
    const d = new Date(); d.setHours(0, 0, 1, 0); const t = d.getTime();
    __lo.put({ id: 'todaywet', k: 'diaper', at: t, d: { wet: true } }); __lo.put({ id: 'todayfeed', k: 'bottle', at: t + 1000, d: { amt: 2, unit: 'oz', milk: 'formula' } });
    const m = Math.floor((t + 1000 - __lo.entries().feed4.at) / 6e4); return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  });
  check(await a.textContent('[data-id=todayfeed] .gappill') === want && await a.$eval('[data-id=todaywet]', x => x.parentNode.className) === 'gap-r', 'Today: hours and bars');
  check((await a.textContent('.gapsum')).includes('longest ' + want) && !!(await a.$('.gapkey')), 'Today: key and summary');
  if (SS) for (const s of ['light', 'dark']) { await a.emulateMedia({ colorScheme: s }); await a.locator('.gapkey').evaluate(e => scrollTo(0, e.getBoundingClientRect().top + scrollY - 300)); await a.screenshot({ path: SS + '/today-' + s + '.png' }); }
  check(!errs.length, 'page errors: ' + errs);
  console.log(pass + ' passed, ' + fail + ' failed'); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
