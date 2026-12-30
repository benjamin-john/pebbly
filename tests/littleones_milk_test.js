// Little Ones: the alert before milk in a container goes bad (lo_milk_tick, its wording and settings).
// Setup: sh tests/setup_db.sh littleones; serve the repo root: python3 -m http.server 8793
// Run:   NODE_PATH=$(npm root -g) node tests/littleones_milk_test.js [db] [port] [screenshot dir]
const { chromium, devices } = require('playwright');
const { spawnSync } = require('child_process');
const { phone } = require('./pg_bridge');
const DB = process.argv[2] || 'littleones', PORT = process.argv[3] || '8793', SS = process.argv[4] || '';
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const sql = q => { const r = spawnSync('psql', ['-h', '/tmp/pebbly-pgtest', '-p', '5439', '-U', 'postgres', '-d', DB, '-At', '-c', q], { encoding: 'utf8' }); if (r.status) console.log(r.stderr); return r.stdout.trim(); };
const until = async (fn, ms) => { const t = Date.now(); while (Date.now() - t < (ms || 9000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
const H = 3600e3, M = 60e3, D = 24 * H;
const count = () => sql(`select count(*) from notifications where type='little.milk_due'`);
(async () => {
  const b = await chromium.launch(), a = await phone(b, devices, DB), errs = [];
  a.setDefaultTimeout(8000); a.on('pageerror', e => errs.push(e.message));
  await a.goto('http://localhost:' + PORT + '/littleones/'); await a.fill('[name=a]', 'Amy'); await a.fill('[name=b]', 'Ben'); await a.click('#createForm [type=submit]');
  await a.click('[data-act=born]'); await a.click('dialog [type=submit]'); await a.waitForSelector('[data-act=feed]');
  const code = new URL(a.url()).searchParams.get('d'), setup = async () => { await a.click('[data-act=menu]'); await a.click('[data-m=jars]'); };
  const lo = q => sql(`select state->'lo'${q} from plan_docs where code='${code}'`);
  const set = (k, v) => sql(`update plan_docs set state = jsonb_set(state, '{lo,${k}}', '${v}'), version = version + 1 where code='${code}'`);
  const tick = ms => sql(`select lo_milk_tick(to_timestamp(${ms} / 1000.0))`);

  /* settings */
  await setup(); check(await a.isChecked('dialog [name=lead][value="12"]') && await a.isVisible('dialog [data-phone]'), '12 hours at first, with this phone’s choice');
  await a.waitForTimeout(400);
  if (SS) { await a.locator('dialog [type=submit]').scrollIntoViewIfNeeded(); await a.screenshot({ path: SS + '/milk.png' }); await a.emulateMedia({ colorScheme: 'dark' }); await a.screenshot({ path: SS + '/milk-dark.png' }); await a.emulateMedia({ colorScheme: 'light' }); }
  await a.click('dialog [name=lead][value="0"] + span'); check(await a.isHidden('dialog [data-phone]'), 'off hides the phone part');
  await a.click('dialog [name=lead][value="12"] + span'); await a.click('dialog [type=submit]');
  check(await until(() => lo(`->>'jarTz'`) !== '') && lo(`->>'jarLead'`) === '', 'saved with the time zone');

  /* the log: 3 oz pumped at 3 pm (UTC), so good until 3 pm four days later, alert at 3 am → 9 pm the evening before */
  await a.evaluate(() => { window.jar = Object.entries(__lo.state().lo.jars).find(x => x[1].n === '1')[0]; });
  const noon = Math.floor(Date.now() / D) * D - 2 * D, P = noon + 15 * H, by = P + 4 * D;
  await a.evaluate(P => __lo.put({ id: 'pumpone', k: 'pump', at: P, d: { l: 2, r: 1, unit: 'oz', jar: jar, fill: __lo.state().lo.jars[jar].f } }), P);
  await until(() => sql(`select count(*) from lo_entries where id='pumpone'`) === '1');
  set('jarTz', '"UTC"');
  const nine = by - 18 * H;                                                     // 9 pm the evening before
  check(tick(nine - M) === '0' && tick(nine + M) === '1', 'at 9 pm instead of 3 am');
  check(tick(nine + 2 * M) === '0' && tick(by - 5 * H) === '0' && count() === '1', 'only once');
  const det = JSON.parse(sql(`select detail from notifications where type='little.milk_due'`));
  const al = await a.evaluate(d => PebblyNotify.alertView({ app: 'little', type: 'little.milk_due', name: '1', detail: d }), det);
  check(/^🫙 Use the milk in Container 1 by \w{3} .*\(3 oz left\)\.$/.test(al.body) && !al.urgent, 'wording: ' + al.body);
  const again = () => sql(`delete from notifications`);
  again(); check(tick(by - 10 * H) === '0' && tick(by - 8 * H + M) === '1', 'logged late: waits until 7 am');
  again(); set('jarTz', '"UTC"'); set('jarLead', '6'); check(tick(by - 6 * H - M) === '0' && tick(by - 6 * H + M) === '1', '6 hours before');
  again(); check(tick(by + M) === '0', 'none once it’s bad');
  set('jarDays', '2'); check(tick(by - 2 * D - 6 * H + M) === '1', 'follows the number of days');

  /* cleared: used up, washed, off */
  await a.evaluate(() => __lo.sync());
  set('jarDays', '4'); again(); tick(by - 5 * H); check(count() === '1', 'waiting');
  await a.evaluate(() => { __lo.put({ id: 'bottleone', k: 'bottle', at: Date.now(), d: { amt: 90, unit: 'ml', milk: 'breast', jars: [{ j: jar, f: __lo.state().lo.jars[jar].f, a: 60 }] } }); });
  await until(() => sql(`select count(*) from lo_entries where id='bottleone'`) === '1');
  again(); tick(by - 5 * H); check(Number(sql(`select detail->>'left' from notifications`)) === 1, 'counts mixed units');
  await a.evaluate(() => { const x = __lo.entries().bottleone; x.d.jars[0].a = 89; __lo.put(x); });
  await until(() => sql(`select data->'jars'->0->>'a' from lo_entries where id='bottleone'`) === '89');
  check(tick(by - 5 * H) === '0' && count() === '0', 'used up: cleared');
  await a.evaluate(() => __lo.remove('bottleone')); await until(() => sql(`select deleted from lo_entries where id='bottleone'`) === 't');
  check(tick(by - 5 * H) === '1', 'bottle deleted: back');
  sql(`update plan_docs set state = jsonb_set(state, array['lo','jars','${det.jar}','f'], '"newfill"') where code='${code}'`);
  check(tick(by - 5 * H) === '0' && count() === '0', 'washed: cleared');
  sql(`update plan_docs set state = jsonb_set(state, array['lo','jars','${det.jar}','f'], '"${det.fill}"') where code='${code}'`);
  tick(by - 5 * H); set('jarLead', '0'); check(tick(by - 5 * H) === '0' && count() === '0', 'off');
  set('jarLead', '12'); set('jarTz', '"Not/AZone"'); check(tick(by - 5 * H) === '0', 'a bad time zone doesn’t break it');
  check(sql(`select has_function_privilege('anon', 'lo_milk_tick(timestamptz)', 'execute')`) === 'f', 'guests can’t run it');
  check(!errs.length, 'page errors: ' + errs);
  console.log(pass + ' passed, ' + fail + ' failed'); await b.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.log(e); process.exit(1); });
