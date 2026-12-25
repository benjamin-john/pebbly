// Little Ones: charts, growth percentiles, solids, tummy time, bath, potty and the next-nap estimate.
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_more_test.js [db] [port] [screenshot dir]
// Covers: WHO percentiles (median baby = 50th, corrected age for an early baby), the nap estimate from age + baby's own
// wake windows (and "bedtime" near the usual bedtime, nothing at night), Solids (foods tried, allergens ticked, saved to
// the database), tummy time timer, bath, potty, the Charts tab (every chart draws, tap shows the day), screenshots.
const { chromium, devices } = require('playwright');
const { spawnSync } = require('child_process');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
const B = 'http://localhost:' + PORT + '/littleones/';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const shot = async (p, name) => { if (SS) await p.screenshot({ path: SS + '/' + name + '.png', fullPage: true }); };
const sql = q => { const r = spawnSync('psql', ['-h', '/tmp/pebbly-pgtest', '-p', '5439', '-U', 'postgres', '-d', DB, '-At', '-c', q], { encoding: 'utf8' }); if (r.status) console.log(r.stderr); return r.stdout.trim(); };
const ents = p => p.evaluate(() => Object.values(__lo.entries()));
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 200)); } return false; };
const local = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); };

(async () => {
  const b = await chromium.launch();
  const a = await phone(b, devices, DB);
  await a.goto(B);
  await a.fill('[name=a]', 'Ben'); await a.fill('[name=b]', 'Amy');
  await a.click('#createForm [type=submit]');
  await a.waitForSelector('[data-act=born]');
  const code = new URL(a.url()).searchParams.get('d');

  /* ---- baby's here, 118 days ago, a girl */
  const bornAt = new Date(); bornAt.setDate(bornAt.getDate() - 118); bornAt.setHours(8, 0, 0, 0);
  await a.click('[data-act=born]');
  await a.fill('dialog [name=born]', local(bornAt.getTime()));
  await a.click('dialog .seg span:has-text("Girl")');
  await a.fill('dialog [name=lb]', '7'); await a.fill('dialog [name=oz]', '2');
  await a.click('dialog [type=submit]');
  await a.waitForSelector('.tabs [data-v=charts]');
  check((await a.$$('.tabs [role=tab]')).length === 4, 'four tabs');
  check((await a.evaluate(() => __lo.state().lo.sex)) === 'girl', 'sex saved');

  /* ---- percentiles */
  const B0 = bornAt.getTime();
  const p50 = await a.evaluate(t => __lo.percentile('w', 3232.2, t), B0);
  check(Math.abs(p50 - 50) < 0.5, 'median girl at birth is the 50th: ' + p50);
  const p4m = await a.evaluate(t => __lo.percentile('w', 6400, t + 122 * 864e5), B0);   // WHO girls 4 mo: M 6.4237 kg
  check(p4m > 46 && p4m < 50, '6.4 kg at 4 months is just under the 50th: ' + p4m);
  const pLow = await a.evaluate(t => __lo.percentile('w', 2000, t), B0);
  check(pLow < 1, 'very small is below the 1st: ' + pLow);
  // birth weight shows a percentile in History (7 lb 2 oz = 3.23 kg ≈ 50th for girls)
  await a.click('.tabs [data-v=history]');
  check(/Weight: 5\dth percentile|Weight: 4\dth percentile/.test(await a.textContent('#view')), 'history shows the percentile: ' + (await a.textContent('#view')).match(/Weight: [^W]*/));

  /* ---- next nap: day D-1 at 10:30, after a week of 2 h daytime wake windows */
  const D1 = new Date(); D1.setDate(D1.getDate() - 1); D1.setHours(0, 0, 0, 0);
  const at = (day, h, m) => { const d = new Date(D1); d.setDate(d.getDate() - day); d.setHours(h, m || 0, 0, 0); return d.getTime(); };
  const sleeps = [];
  for (let day = 7; day >= 1; day--) {
    sleeps.push([at(day, 9), at(day, 10)], [at(day, 12), at(day, 13)], [at(day, 15), at(day, 16)], [at(day, 19, 30), at(day - 1, 6, 30)]);
  }
  sleeps.push([at(0, 9), at(0, 10)]);
  await a.evaluate(list => list.forEach((s, i) => __lo.put({ id: 'nap' + i + 'x', k: 'sleep', at: s[0], end: s[1], d: {} })), sleeps);
  let g = await a.evaluate(t => __lo.napGuess(t), at(0, 10, 30));
  check(g && g.n >= 3 && g.own === 120, 'own wake windows 2 h: ' + JSON.stringify(g));
  check(g && g.win === 115 && !g.bed && new Date(g.at).getHours() === 11 && new Date(g.at).getMinutes() === 55, 'next nap 11:55 (age 1:30–2 h, own 2 h): ' + (g && new Date(g.at)));
  await a.evaluate(t => __lo.put({ id: 'napz9x', k: 'sleep', at: t - 3600e3, end: t, d: {} }), at(0, 17));
  g = await a.evaluate(t => __lo.napGuess(t), at(0, 17, 10));
  check(g && g.bed && new Date(g.at).getHours() === 19 && new Date(g.at).getMinutes() === 30, 'near bedtime says bedtime at the usual 7:30: ' + JSON.stringify(g));
  await a.evaluate(t => __lo.put({ id: 'napz10x', k: 'sleep', at: t - 3 * 3600e3, end: t, d: {} }), at(0, 23, 50));
  g = await a.evaluate(t => __lo.napGuess(t + 600e3), at(0, 23, 50));
  check(g && g.night, 'night wake-up: no nap time');
  // today's real line: a sleep that ended 30 min ago (daytime or not, the dialog explains when there is one)
  await a.click('.tabs [data-v=today]');

  /* ---- solids */
  await a.click('[data-act=log][data-m=solids]');
  await a.click('dialog [type=submit]');
  check((await a.textContent('dialog .err')).includes('ate'), 'solids need a food');
  await a.fill('dialog [name=foods]', 'Banana, peanut butter, banana');
  await a.click('dialog .seg span:has-text("Loved it")'); await a.click('dialog .seg span:has-text("Some")');
  await a.click('dialog [type=submit]');
  let sol = (await ents(a)).filter(x => x.k === 'solids');
  check(sol.length === 1 && JSON.stringify(sol[0].d.f) === '["Banana","peanut butter"]' && sol[0].d.like === 3 && sol[0].d.amt === 2, 'solids saved: ' + JSON.stringify(sol[0] && sol[0].d));
  check((await a.textContent('#toast')).includes('First time'), 'first time toast');
  await a.click('[data-act=log][data-m=solids]');
  await a.click('dialog [data-food="Banana"]');
  check((await a.inputValue('dialog [name=foods]')) === 'Banana', 'chip fills the food');
  await a.click('dialog [name=react]'); await a.fill('dialog [name=note]', 'red cheeks');
  await a.click('dialog [type=submit]');
  await a.click('.tabs [data-v=history]');
  const hist = await a.textContent('#view');
  check(hist.includes('Foods tried') && hist.includes('2 foods') && hist.includes('2 times'), 'foods tried list');
  check(await a.$('.chip.done:has-text("Peanut")') && !(await a.$('.chip.done:has-text("Egg")')), 'peanut ticked, egg not');
  check(hist.includes('possible reaction'), 'reaction flagged');

  /* ---- tummy time, bath, potty */
  await a.click('.tabs [data-v=today]');
  await a.click('[data-act=log][data-m=tummy]'); await a.click('dialog [data-now]');
  await a.waitForSelector('text=🤸 Tummy time');
  await a.evaluate(() => { const t = Object.values(__lo.entries()).find(x => x.k === 'tummy'); t.at -= 6 * 60e3; __lo.put(t); });
  await a.click('[data-act=tummy-done]');
  const tm = (await ents(a)).find(x => x.k === 'tummy');
  check(tm && tm.end - tm.at >= 6 * 60e3, 'tummy time timer saved');
  check((await a.textContent('#progress')).includes('Tummy time'), 'today shows tummy time');
  await a.click('[data-act=log][data-m=bath]'); await a.click('dialog [type=submit]');
  await a.click('[data-act=log][data-m=potty]'); await a.click('dialog [data-pt=pee]');
  await a.click('[data-act=log][data-m=potty]'); await a.click('dialog [name=acc]'); await a.click('dialog [data-pt=both]');
  const pt = (await ents(a)).filter(x => x.k === 'potty');
  check(pt.length === 2 && pt.some(x => x.d.pee && !x.d.poo && !x.d.acc) && pt.some(x => x.d.pee && x.d.poo && x.d.acc), 'potty entries');
  const todayTxt = await a.textContent('#view');
  check(todayTxt.includes('Bath') && todayTxt.includes('Accident: pee + poop') && todayTxt.includes('1 in the potty, 1 accident'), 'today log and line');
  await shot(a, 'more-today');

  /* ---- saved to the database */
  check(await until(() => sql("select count(*) from lo_entries e join plan_docs d on d.id = e.doc_id where d.code = '" + code + "' and e.kind in ('solids','tummy','bath','potty')") === '6'), 'new kinds saved to the database');

  /* ---- charts */
  await a.evaluate(d1 => { for (let day = 0; day < 8; day++) for (let h = 1; h < 24; h += 3) {
    const t = d1 - day * 864e5 + h * 36e5; __lo.put({ id: 'fd' + day + 'h' + h, k: h % 2 ? 'bottle' : 'feed', at: t, end: h % 2 ? undefined : t + 15 * 60e3, d: h % 2 ? { amt: 3 + (day % 3) / 2, unit: 'oz', milk: 'formula' } : { l: 420, r: 480 } });
    __lo.put({ id: 'dp' + day + 'h' + h, k: 'diaper', at: t + 30 * 60e3, d: h % 6 === 1 ? { wet: 1, dirty: 1 } : { wet: 1 } }); } }, D1.getTime());
  await a.click('.tabs [data-v=charts]');
  await a.waitForSelector('svg.chart');
  const n = (await a.$$('svg.chart')).length;
  check(n >= 6, 'charts drawn: ' + n);   // day by day, sleep, feeds, diapers, tummy, growth
  check((await a.textContent('#growth')).includes('percentile'), 'growth card shows a percentile');
  await a.click('#view .card:nth-of-type(2) svg [data-tip] >> nth=-2');
  check(/sleep/.test(await a.textContent('#view .card:nth-of-type(2) .ctip')), 'tap shows the day: ' + await a.textContent('#view .card:nth-of-type(2) .ctip'));
  await a.click('[data-act=gind][data-v=h]');
  check((await a.textContent('#growth')).includes('Add a measurement'), 'head chart without measurements');
  await a.click('[data-act=gind][data-v=w]');
  await a.click('[data-act=cdays][data-v="30"]');
  check((await a.getAttribute('[data-act=cdays][data-v="30"]', 'aria-pressed')) === 'true', '30 days');
  await shot(a, 'charts');
  // early baby: due date 5 weeks after birth → corrected age
  const before = await a.evaluate(t => __lo.percentile('w', 6000, t), Date.now());
  await a.click('[data-act=menu]'); await a.click('dialog [data-m=settings]');
  const due = new Date(B0 + 35 * 864e5); await a.fill('dialog [name=due]', due.toISOString().slice(0, 10));
  await a.click('dialog [type=submit]');
  const after = await a.evaluate(t => __lo.percentile('w', 6000, t), Date.now());
  check(after > before + 5, 'corrected age raises the percentile: ' + before + ' → ' + after);
  check((await a.textContent('#growth')).includes('corrected age'), 'says corrected age');
  check((await a.evaluate(() => __lo.doctorText())).includes('Solid foods tried (2)'), 'doctor summary lists foods');

  await a.emulateMedia({ colorScheme: 'dark' });
  await a.click('[data-act=cdays][data-v="7"]');
  await shot(a, 'charts-dark');
  await a.setViewportSize({ width: 360, height: 780 });
  const wide = await a.evaluate(() => document.documentElement.scrollWidth);
  check(wide <= 360, 'no sideways scroll at 360px (' + wide + ')');

  /* ---- export: a ZIP of CSVs that unzip reads, and JSON */
  const fs = require('fs'), os = require('os'), path = require('path'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lo-export-'));
  await a.evaluate(t => __lo.put({ id: 'gr60x', k: 'growth', at: t + 70 * 864e5, d: { g: 4500, cm: 55 } }), B0);   // 5 weeks corrected
  await a.click('[data-act=menu]'); await a.click('dialog [data-m=export]');
  let [dl] = await Promise.all([a.waitForEvent('download'), a.click('dialog [type=submit]')]);
  check(/^little-ones-ben-amy-\d{4}-\d\d-\d\d\.zip$/.test(dl.suggestedFilename()), 'zip name: ' + dl.suggestedFilename());
  const zf = path.join(dir, 'x.zip'); await dl.saveAs(zf);
  const py = spawnSync('python3', ['-I', '-c', 'import sys,zipfile,csv,io,json\nz=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None\nout={n:list(csv.reader(io.StringIO(z.read(n).decode("utf-8-sig")))) for n in z.namelist()}\nprint(json.dumps(out))', zf], { encoding: 'utf8' });
  check(py.status === 0, 'zip opens: ' + py.stderr);
  const z = py.status === 0 ? JSON.parse(py.stdout) : {};
  const names = Object.keys(z);
  check(['all_entries.csv', 'daily_totals.csv', 'feeds.csv', 'diapers.csv', 'sleep.csv', 'solids.csv', 'tummy_time.csv', 'bath.csv', 'potty.csv', 'growth.csv'].every(n => names.includes(n)), 'csv files: ' + names.join(' '));
  const solidsCsv = z['solids.csv'] || [];
  check(solidsCsv[0] && solidsCsv[0].join() === 'time,foods,how_much,liked,possible_reaction,note,logged_by' && solidsCsv.some(r => r[1] === 'Banana; peanut butter' && r[3] === 'loved it'), 'solids csv: ' + JSON.stringify(solidsCsv[1]));
  const growthCsv = z['growth.csv'] || [];
  check(growthCsv[1] && growthCsv[1][7] === '' && growthCsv[2] && Number(growthCsv[2][7]) > 10 && Number(growthCsv[2][8]) > 10, 'growth csv has percentiles (none before the due date): ' + JSON.stringify(growthCsv.slice(1)));
  check((z['all_entries.csv'] || []).length - 1 === (await ents(a)).length, 'every entry in all_entries.csv');
  check((z['daily_totals.csv'] || []).length > 100, 'a row per day since birth');
  await a.click('[data-act=menu]'); await a.click('dialog [data-m=export]'); await a.click('dialog .opt:has-text("JSON")');
  if (SS) await a.screenshot({ path: SS + '/export.png' });
  [dl] = await Promise.all([a.waitForEvent('download'), a.click('dialog [type=submit]')]);
  const jf = path.join(dir, 'x.json'); await dl.saveAs(jf);
  const J = JSON.parse(fs.readFileSync(jf, 'utf8'));
  check(J.baby.sex === 'girl' && J.entries.length === (await ents(a)).length && J.entries.some(e => e.type === 'growth' && e.percentiles && e.percentiles.weight), 'json has everything');
  check(await a.evaluate(() => JSON.parse(localStorage.getItem('pebbly_little_ui'))), 'format remembered');

  /* ---- the app shortcut opens the most recent space */
  await a.goto(B + '?last'); await a.waitForSelector('.tabs');
  check(new URL(a.url()).searchParams.get('d') === code, '?last opens the most recent space');
  const fresh = await b.newPage(); await fresh.goto(B + '?last'); await fresh.waitForSelector('#createForm');
  check(!new URL(fresh.url()).search, '?last with nothing saved shows the start page');
  await fresh.close();
  check(!a.errs.length, 'page errors: ' + a.errs.join(' | '));
  await b.close();
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
