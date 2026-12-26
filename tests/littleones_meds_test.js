// Little Ones: repeating medicines (who for, required / as needed, reminders, overdue card, Taken, Skip).
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_meds_test.js [db] [port] [screenshot dir]
// Covers: setting one up, the red card, Taken (asks when, with undo) on both phones, too-early warning, as needed, Skip, the
// person in the log, hand-logged doses counting, baby-only AI and doctor text, lo_med_tick timing, one reminder per dose and clearing, stop.
const { chromium, devices } = require('playwright');
const { spawnSync } = require('child_process');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
const B = 'http://localhost:' + PORT + '/littleones/';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const shot = async (p, name) => { if (SS) await p.screenshot({ path: SS + '/' + name + '.png' }); };
const sql = q => { const r = spawnSync('psql', ['-h', '/tmp/pebbly-pgtest', '-p', '5439', '-U', 'postgres', '-d', DB, '-At', '-c', q], { encoding: 'utf8' }); if (r.status) console.log(r.stderr); return r.stdout.trim(); };
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
const doses = p => p.evaluate(() => Object.values(__lo.entries()).filter(x => x.k === 'med').sort((a, b) => a.at - b.at));
const local = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); };
const H = 3600e3, M = 60e3;

(async () => {
  const b = await chromium.launch();
  const a = await phone(b, devices, DB), c = await phone(b, devices, DB), errs = [];
  for (const p of [a, c]) { p.setDefaultTimeout(8000); p.on('pageerror', e => errs.push(e.message)); }
  await a.goto(B);
  await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben'); await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]'); await a.fill('dialog [name=baby]', 'June'); await a.click('dialog [type=submit]');
  await a.waitForSelector('[data-act=log][data-m=med]');
  const code = new URL(a.url()).searchParams.get('d');
  await c.goto(a.url()); await c.click('[data-act=iam][data-slot=b]');

  const plan = async (o) => {
    await a.click('[data-act=log][data-m=med]'); await a.click('[data-plan]');
    if (o.look) await o.look();
    await a.fill('dialog [name=name]', o.n); await a.fill('dialog [name=every]', String(o.every)); if (o.dose) await a.fill('dialog [name=dose]', o.dose);
    if (o.who) await a.click('dialog [name=for][value=' + o.who + '] + span'); if (o.fn) await a.fill('dialog [name=fn]', o.fn);
    if (o.prn) await a.click('dialog .seg span:has-text("As needed")');
    if (o.start) await a.fill('dialog [name=start]', local(o.start));
    if (o.noRemind) await a.uncheck('dialog [name=remind]');
    if (o.shot) await shot(a, o.shot);
    await a.click('dialog [type=submit]');
  };
  /* ---- set up: Mother's required one, 70 min overdue */
  const start = Math.floor((Date.now() - 70 * M) / M) * M;
  await plan({ n: 'Ibuprofen', dose: '600 mg', every: 6, who: 'mom', start, shot: 'med-setup', look: async () => {
    check(await a.isChecked('dialog [name=for][value=baby]') && (await a.textContent('dialog')).includes('June'), 'for the baby, by name, unless changed');
    check(await a.isChecked('dialog [name=need][value="1"]') && await a.isChecked('dialog [name=remind]'), 'required with reminders at first');
    await a.click('dialog [type=submit]'); check(/name/.test(await a.textContent('dialog .err')), 'needs a name');
  } });
  check(/Ibuprofen 600 mg · Mother/.test(await a.textContent('#medsdue')) && /Overdue by 1h 1\dm/.test(await a.textContent('#medsdue')), 'overdue card: ' + await a.textContent('#medsdue'));
  check(await until(() => c.$('#medsdue')), 'overdue on the other phone');

  /* ---- reminders */
  await until(() => sql(`select state->'lo'->'meds' from plan_docs where code='${code}'`).includes('Ibuprofen'));
  const tick = ms => sql(`select lo_med_tick(to_timestamp(${ms} / 1000.0))`);
  check(tick(start - M) === '0', 'no reminder before it’s due');
  check(tick(start + M) === '1' && tick(start + 2 * M) === '0', 'one when due');
  check([31, 61, 91, 121].every(m => tick(start + m * M) === '0') && sql(`select count(*) from notifications where type='little.med_due'`) === '1', 'only once, even if nobody marks it taken');
  const det = JSON.parse(sql(`select detail from notifications where type='little.med_due' order by id limit 1`));
  const al = await a.evaluate(d => PebblyNotify.alertView({ app: 'little', type: 'little.med_due', name: 'Ibuprofen', detail: d }), det);
  check(/^💊 Time for Mother’s Ibuprofen 600 mg \(due /.test(al.body) && al.urgent, 'alert wording: ' + al.body);
  check(sql(`set role anon; select has_function_privilege('anon', 'lo_med_tick(timestamptz)', 'execute')`).endsWith('f'), 'guests can’t run it');
  sql(`update plan_docs set state = jsonb_set(state, '{lo,meds,bad}', '{"n":"x","every":"zz","remind":1}') where code='${code}'`);
  check(tick(start + 122 * M) === '0', 'nonsense settings are skipped');
  sql(`update plan_docs set state = state #- '{lo,meds,bad}' where code='${code}'`);

  /* ---- Taken */
  await shot(a, 'med-overdue');
  await c.click('#medsdue [data-act=med-take]');
  check(/When was it taken/.test(await c.textContent('dialog')) && (await doses(c)).length === 0, 'Taken asks when first');
  await c.waitForTimeout(300); await shot(c, 'med-when'); await c.click('dialog [type=submit]');
  check(!(await c.$('#medsdue')) && /Medicines \(1\)/.test(await c.textContent('#meds')) && /Ibuprofen/.test(await c.textContent('.mfold span')) && !(await c.$('#meds .meds')), 'the rest is folded into one line');
  await c.click('.mfold'); await a.waitForSelector('.mfold'); await a.click('.mfold');
  check(!(await c.$('#medsdue')) && /Next /.test(await c.textContent('#meds')), 'Taken clears it');
  check(await until(async () => !(await a.$('#medsdue'))), 'cleared on the other phone too');
  check(/Ibuprofen 600 mg \(every 6 h\) · Mother/.test(await a.textContent('#view .tl')) && /Ben/.test(await a.textContent('#view .tl')), 'log says who it was for and who logged it');
  check(await until(() => sql(`select count(*) from notifications where type='little.med_due'`) === '0'), 'waiting reminders cleared');
  const t0 = (await doses(a))[0].at;
  check(tick(t0 + 6 * H - M) === '0' && tick(t0 + 6 * H + M) === '1', 'next reminder counts from the dose taken');
  await c.click('#toast [data-undo], [data-undo]'); check(await until(() => c.$('#medsdue')), 'undo brings it back');
  await c.click('#medsdue .mi'); await c.click('dialog [data-ago="30"]'); await c.click('dialog [type=submit]');
  check(await until(async () => (await doses(a)).some(x => Math.abs(Date.now() - 30 * M - x.at) < 2 * M)), 'can say it was 30 minutes ago');
  await a.click('#meds [data-act=med-take]');
  check(/Not due yet/.test(await a.textContent('dialog')) && (await doses(a)).length === 1, 'too early: warns, doesn’t log');
  await shot(a, 'med-early');
  await a.click('dialog [data-close]');

  /* ---- skip */
  await plan({ n: 'Vitamin D', dose: '1 drop', every: 24, start: Date.now() - 2 * H, noRemind: true });
  check(/Vitamin D 1 drop · June/.test(await a.textContent('#medsdue')), 'baby’s medicine due');
  await a.click('#medsdue .mi'); await a.click('[data-skip]');
  check(!(await a.$('#medsdue')) && (await doses(a)).length === 1, 'skipped without logging');
  check(await a.evaluate(() => { const m = Object.values(__lo.state().lo.meds).find(x => x.n === 'Vitamin D'); return m.next > Date.now() + 21 * 36e5 && m.next < Date.now() + 23 * 36e5; }), 'next one a day after the skipped one');
  await a.click('#meds li:has-text("Vitamin D") [data-act=med-take]'); await a.click('dialog [type=submit]');
  check((await doses(a)).length === 2, 'can still be logged early');

  /* ---- as needed, for someone else */
  await plan({ n: 'Tylenol', every: 6, who: 'other', fn: 'Ben', prn: true });
  check(!(await a.$('#medsdue')) && /Tylenol · Ben/.test(await a.textContent('#meds')) && /OK to take now/.test(await a.textContent('#meds')), 'as needed is never overdue');
  await a.click('[data-act=log][data-m=med]');
  check(await a.locator('dialog .meds li').count() === 3 && !(await a.isVisible('dialog [name=name]')), 'Medicine button lists the repeating ones first'); await a.waitForTimeout(300); await shot(a, 'med-button');
  await a.click('dialog .meds li:has-text("Tylenol") [data-act=med-take]');
  check(/When was it taken/.test(await a.textContent('dialog[open]')) && await a.locator('dialog[open]').count() === 1, 'and logs them'); await a.click('dialog[open] [data-close]');
  await a.click('[data-act=log][data-m=med]'); await a.click('dialog [data-once] > summary');           // logged by hand: same name and person counts as a dose of it
  await a.fill('dialog [name=name]', 'tylenol'); await a.click('dialog [name=for][value=other] + span'); await a.fill('dialog [name=fn]', 'Ben'); await a.click('dialog [type=submit]');
  check(/OK after/.test(await a.textContent('#meds li:has-text("Tylenol")')), 'hand-logged dose counts');
  await until(() => sql(`select count(*) from lo_entries where kind='med' and data->>'fn'='Ben'`) === '1');
  await a.click('[data-act=log][data-m=med]'); await a.click('dialog [data-once] > summary');           // the baby's Tylenol is a different one
  await a.fill('dialog [name=name]', 'Tylenol'); await a.fill('dialog [name=dose]', '1.25 ml'); await a.click('dialog [type=submit]');
  const ds = await doses(a), ty = ds.find(x => x.d.fn === 'Ben');
  check(ty.d.m && !ds.find(x => x.d.dose === '1.25 ml').d.m, 'same name for another person isn’t');
  sql(`delete from notifications`);
  const day = ty.at + 6 * H;
  check(tick(day + M) !== '0' && sql(`select count(*) from notifications where detail->>'who'='Ben'`) === '1' && (tick(day + 32 * M), sql(`select count(*) from notifications where detail->>'who'='Ben'`)) === '1', 'as needed: one reminder, no repeats');
  const al2 = await a.evaluate(d => PebblyNotify.alertView({ app: 'little', type: 'little.med_due', name: 'Tylenol', detail: d }), JSON.parse(sql(`select detail from notifications where detail->>'who'='Ben'`)));
  check(al2.body === '💊 Ben’s Tylenol can be taken again if needed.', 'as needed wording: ' + al2.body);

  /* ---- summaries: only the baby's */
  for (const [k, t] of [['doctor', await a.evaluate(() => __lo.doctorText())], ['AI', await a.evaluate(() => __lo.aiPrompt('doctor'))]])
    check(t.includes('Vitamin D') && t.includes('1.25 ml') && !t.includes('Ibuprofen') && !t.includes('· Ben') && !t.includes('Mother'), k + ' has only the baby’s medicine');
  check((await a.evaluate(() => JSON.stringify(__lo.exportCsvs()))).includes('Mother,Ibuprofen'), 'export has everyone, with a “for” column');
  await a.click('#view .tl li:has-text("Ibuprofen") [data-act=entry]');
  check(await a.isChecked('dialog [name=for][value=mom]'), 'editing keeps the person'); await a.click('dialog [type=submit]');
  check(!!(await doses(a)).find(x => x.d.name === 'Ibuprofen').d.m, 'and the link to the repeating one');
  await a.evaluate(() => document.querySelector('#meds').scrollIntoView()); await shot(a, 'med-list');
  await a.emulateMedia({ colorScheme: 'dark' }); await shot(a, 'med-dark');

  /* ---- becomes due while the page is open; stop */
  await plan({ n: 'Iron', every: 12, start: Date.now() + H });
  await a.evaluate(() => {      // last taken 12 hours ago, less 3 seconds
    const l = __lo.state().lo.meds, id = Object.keys(l).find(k => l[k].n === 'Iron');
    __lo.put({ id: 'irondose1', k: 'med', at: Date.now() - 12 * 36e5 + 3000, d: { name: 'Iron', m: id } });
  });
  check(!(await a.$('#medsdue')), 'not due for a moment'); check(await until(() => a.$('#medsdue')), 'turns red by itself when due');
  await a.click('#medsdue .mi'); await a.click('[data-edit]'); await a.click('[data-stop]');
  check(!(await a.$('#medsdue')) && !(await a.textContent('#meds')).includes('Iron'), 'stopped');
  await a.click('.mfold'); check(!(await a.$('#meds .meds')), 'folds up again');
  await a.setViewportSize({ width: 360, height: 740 }); await a.evaluate(() => document.querySelector('#meds').scrollIntoView({ block: 'center' })); await shot(a, 'med-folded');
  check(await a.evaluate(() => document.documentElement.scrollWidth) <= 360, 'fits 360px');
  check(!errs.length, 'page errors: ' + errs);
  console.log(pass + ' passed, ' + fail + ' failed');
  await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
