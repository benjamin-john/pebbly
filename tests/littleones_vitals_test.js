// Little Ones: blood pressure, heart rate and baby's heart rate readings on the pregnancy screen (kind 'vitals').
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_vitals_test.js [db] [port] [screenshot dir]
// Covers: adding a reading (saved to the database), the high blood pressure warning, editing, checks on the numbers,
// the reading staying off the baby log, CSV export and Copy for AI, the other parent's phone seeing it.
const { chromium, devices } = require('playwright');
const { spawnSync } = require('child_process');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
const B = 'http://localhost:' + PORT + '/littleones/';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const shot = async (p, name) => { if (SS) await p.screenshot({ path: SS + '/' + name + '.png', fullPage: true }); };
const sql = q => { const r = spawnSync('psql', ['-h', '/tmp/pebbly-pgtest', '-p', '5439', '-U', 'postgres', '-d', DB, '-At', '-c', q], { encoding: 'utf8' }); if (r.status) console.log(r.stderr); return r.stdout.trim(); };
const ents = p => p.evaluate(() => Object.values(__lo.entries()).filter(x => x.k === 'vitals'));
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 200)); } return false; };

(async () => {
  const b = await chromium.launch();
  const a = await phone(b, devices, DB);
  await a.goto(B);
  await a.fill('[name=a]', 'Ben'); await a.fill('[name=b]', 'Amy');
  await a.click('#createForm [type=submit]');
  await a.waitForSelector('#vitals');
  const code = new URL(a.url()).searchParams.get('d');
  check(await a.isVisible('#vitals [data-act=vitals]'), 'Add a reading button on the pregnancy screen');

  /* ---- a normal reading */
  await a.click('[data-act=vitals]');
  await a.fill('dialog [name=sys]', '118'); await a.fill('dialog [name=dia]', '76');
  await a.fill('dialog [name=hr]', '82'); await a.fill('dialog [name=fhr]', '144');
  await shot(a, 'vitals_dialog');
  await a.click('dialog [type=submit]');
  await until(async () => (await ents(a)).length === 1);
  let v = (await ents(a))[0];
  check(v && v.d.sys === 118 && v.d.dia === 76 && v.d.hr === 82 && v.d.fhr === 144, 'reading saved: ' + JSON.stringify(v && v.d));
  check(/BP 118\/76 · Heart rate 82 · Baby 144 bpm/.test(await a.textContent('#vitals')), 'reading listed');
  check(!(await a.isVisible('#vitals .banner')), 'no warning for a normal reading');
  check(await until(() => sql(`select count(*) from lo_entries e join plan_docs d on d.id = e.doc_id where d.code = '${code}' and e.kind = 'vitals' and not e.deleted`) === '1'), 'reading in the database');

  /* ---- checks */
  await a.click('[data-act=vitals]');
  await a.fill('dialog [name=sys]', '120'); await a.click('dialog [type=submit]');
  check(/both/.test(await a.textContent('dialog .err')), 'needs both numbers');
  await a.fill('dialog [name=dia]', '130'); await a.click('dialog [type=submit]');
  check(/Check the blood pressure/.test(await a.textContent('dialog .err')), 'bottom number above top refused');
  await a.fill('dialog [name=sys]', ''); await a.fill('dialog [name=dia]', ''); await a.click('dialog [type=submit]');
  check(/at least one/.test(await a.textContent('dialog .err')), 'empty refused');
  /* ---- baby's heart rate only */
  await a.fill('dialog [name=fhr]', '150'); await a.fill('dialog [name=note]', 'Checkup'); await a.click('dialog [type=submit]');
  await until(async () => (await ents(a)).length === 2);
  check(/Baby 150 bpm \(Checkup\)/.test(await a.textContent('#vitals')), 'baby heart rate only, with note');

  /* ---- high, then edit to severe */
  await a.click('[data-act=vitals]');
  await a.fill('dialog [name=sys]', '142'); await a.fill('dialog [name=dia]', '88'); await a.click('dialog [type=submit]');
  await until(async () => (await ents(a)).length === 3);
  await a.waitForSelector('#vitals .banner');
  check(/is high/.test(await a.textContent('#vitals .banner')), 'high warning');
  await shot(a, 'vitals_high');
  const hi = (await ents(a)).find(x => x.d.sys === 142);
  await a.click(`#vitals [data-id="${hi.id}"]`);
  check(await a.inputValue('dialog [name=sys]') === '142', 'edit opens with the numbers');
  await a.fill('dialog [name=dia]', '112'); await a.click('dialog [type=submit]');
  await until(async () => (await ents(a)).some(x => x.d.dia === 112));
  check(/very high/.test(await a.textContent('#vitals .banner')), 'severe warning');

  /* ---- export, AI, off the baby log */
  const files = await a.evaluate(() => __lo.exportCsvs());
  const f = files.find(x => x[0] === 'blood_pressure_heart_rate.csv');
  check(f && /systolic,diastolic,heart_rate,baby_heart_rate/.test(f[1]) && /,118,76,82,144,/.test(f[1]), 'CSV export');
  const pr = await a.evaluate(() => __lo.aiPrompt('vitals'));
  check(/BP 118\/76/.test(pr) && /BP 142\/112/.test(pr), 'Copy for AI includes readings');

  /* ---- the other phone sees them */
  const c = await phone(b, devices, DB);
  await c.goto(B + '?d=' + code);
  await c.click('[data-slot=b]').catch(() => {});
  await c.waitForSelector('#vitals');
  check(await until(async () => /BP 118\/76/.test(await c.textContent('#vitals'))), 'other phone sees readings');

  /* ---- dark mode screenshot */
  if (SS) { await a.emulateMedia({ colorScheme: 'dark' }); await a.reload(); await a.waitForSelector('#vitals'); await shot(a, 'vitals_dark'); }

  /* ---- baby born: readings stay off the Today log */
  await a.click('[data-act=born]'); await a.click('dialog [type=submit]');
  await a.waitForSelector('[data-act=tab][data-v=today]');
  check(!/BP /.test(await a.textContent('#view')), 'readings not in baby Today log');

  await b.close();
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
