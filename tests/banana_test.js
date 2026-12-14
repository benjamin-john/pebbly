// Banana for Scale (/banana/): scoring (bullseye, ties share a place, next place after a tie), unit list, a full
// one-phone game (pass the phone to everyone, measure in cm and in feet/inches, reveal, final scores), and a
// two-phone game against a local Postgres (spin seen on both phones, pass the phone to a player without one,
// hidden guesses, reveal on both). Also checks the play-together QR / Code / Link screen and its join count.
// Setup: sh tests/setup_db.sh bfs; serve the repo root on port 8793 (python3 -m http.server 8793), then:
//   NODE_PATH=$(npm root -g) node tests/banana_test.js        (SHOTS=<folder> to save screenshots)
const { chromium, devices } = require('playwright');
const { phone } = require('./pg_bridge');
const B = 'http://localhost:' + (process.env.PORT || 8793);
const DB = process.env.DB || 'bfs';
let pass = 0, fail = 0;
function check(ok, msg) { if (ok) pass++; else { fail++; console.log('FAIL: ' + msg); } }
const shot = (p, name, full) => process.env.SHOTS ? p.screenshot({ path: process.env.SHOTS + '/' + name + '.png', fullPage: !!full }) : null;
async function mk(browser, dark) {
  const p = await phone(browser, devices, DB, { reducedMotion: 'reduce', colorScheme: dark ? 'dark' : 'light' });
  await p.context().route('**cloudflareinsights**', r => r.abort());
  return p;
}
async function waitFor(p, fn, arg, ms) { try { await p.waitForFunction(fn, arg, { timeout: ms || 8000 }); return true; } catch (e) { return false; } }
async function type(p, s) { for (const ch of s) await p.click('.kk[data-k="' + ch + '"]'); }
const G = p => p.evaluate(() => window.__bfs.game());
async function addPlayers(p, names) { for (const n of names) { await p.fill('#newPlayer', n); await p.click('#addPlayerForm button'); } }
// Pick, spin and start guessing on a phone that can act for the picker.
async function pickAndSpin(p, item) {
  await p.waitForSelector('#item'); await p.fill('#item', item);
  await p.click('[data-a=spin]'); await p.waitForSelector('[data-a=go]:not([disabled])');
  await p.click('[data-a=go]');
}
async function measureCm(p, cm) {
  await p.waitForSelector('#mmode'); await p.click('[data-mode=cm]');
  await p.fill('#mcm', String(cm)); await p.click('[data-a=reveal]');
  await p.waitForSelector('.answer');
}

(async () => {
  const browser = await chromium.launch();
  const p = await mk(browser);
  await p.goto(B + '/banana/');
  await p.evaluate(() => localStorage.clear()); await p.reload();

  /* ---------------- scoring and units */
  const sc = await p.evaluate(() => {
    const S = window.__bfs.score, pick = rows => rows.map(r => r.pid + ':' + r.pts).join(' ');
    return {
      plain: pick(S({ a: 4, b: 5, c: 7, d: 9 }, 4.5)),               // a and b tie (0.5 off) → both 5, c 3, d 2
      bull: pick(S({ a: 4.5, b: 5, c: 3, d: 9 }, 4.5)),              // a bullseye 10, b 2nd 3, c 3rd 2
      near: pick(S({ a: 102, b: 98 }, 100)),                          // both within 2% → both 10
      round: pick(S({ a: 0.3, b: 0.5 }, 0.26)),                       // a rounds to the same tenth → bullseye
      four: pick(S({ a: 1, b: 2, c: 3, d: 4, e: 5 }, 0)),             // fifth place gets nothing
      units: window.__bfs.UNITS.map(u => u.id), f1: window.__bfs.fmtIn(31.375), f2: window.__bfs.fmtIn(0.875), f3: window.__bfs.fmtIn(12)
    };
  });
  check(sc.plain === 'a:5 b:5 c:3 d:2', 'tie shares first, next takes second: ' + sc.plain);
  check(sc.bull === 'a:10 b:3 c:2 d:0', 'bullseye counts as first: ' + sc.bull);
  check(sc.near === 'a:10 b:10' || sc.near === 'b:10 a:10', 'within 2% is a bullseye: ' + sc.near);
  check(/a:10/.test(sc.round), 'same tenth is a bullseye: ' + sc.round);
  check(sc.four === 'a:5 b:3 c:2 d:0 e:0', 'only three places score: ' + sc.four);
  check(sc.units.length === 18 && !sc.units.includes('door') && !sc.units.includes('bat') && sc.units.includes('racket') && sc.units.includes('bed'), 'units: ' + sc.units);
  check(sc.f1 === '2 ft 7⅜ in' && sc.f2 === '⅞ in' && sc.f3 === '1 ft', 'inch format: ' + [sc.f1, sc.f2, sc.f3]);

  /* ---------------- setup */
  check(await p.isDisabled('#startBtn'), 'needs 2 players');
  await addPlayers(p, ['Amy', 'Ben', 'Cal']);
  await p.click('#roundsDown'); await p.click('#roundsDown');
  check((await p.textContent('#roundsN')) === '1', 'rounds down to 1');
  // a custom unit, then switch every unit but two off and back on
  await p.fill('#nuEmoji', '👟'); await p.fill('#nuName', 'Dad’s shoe'); await p.fill('#nuSize', '12'); await p.click('#nuAdd');
  check((await p.$$('.utog')).length === 19, 'custom unit listed');
  await shot(p, 'bfs-setup', true);
  await p.click('#bookBtn'); check(await p.isVisible('#bookDlg'), 'rulebook opens');
  check(/Bullseye/.test(await p.textContent('#bookDlg')) && (await p.$$('#bookUnits span')).length === 19, 'rulebook lists points and units');
  await shot(p, 'bfs-rulebook'); await p.click('#bookDlg [data-close]');
  await p.click('#startBtn');
  await p.waitForSelector('#play:not([hidden])');
  check(/Round 1 of 1 · Amy picks/.test(await p.textContent('#sub')), 'Amy picks first');

  /* ---------------- one phone: turn 1 */
  await p.fill('#item', 'picture frame');
  await p.click('[data-dim=width]');
  await p.click('[data-a=spin]');
  await p.waitForSelector('[data-a=go]');
  let g = await G(p);
  const u1 = g.units.find(u => u.id === g.cur.unit);
  check(!!u1 && g.cur.spins === 1, 'spun: ' + (u1 && u1.id));
  check((await p.textContent('.landed')).toLowerCase().includes(u1.many), 'landed shows unit');
  await shot(p, 'bfs-spun');
  await p.click('[data-a=spin]');           // the free re-spin
  await p.waitForSelector('[data-a=go]');
  g = await G(p);
  check(g.cur.spins === 2 && g.cur.unit !== u1.id, 're-spin lands somewhere else');
  check(!(await p.$('[data-a=spin]')), 'only one re-spin');
  const u = g.units.find(x => x.id === g.cur.unit);
  await p.click('[data-a=go]');
  check(new RegExp('How wide is the picture frame, in ' + u.many).test(await p.textContent('.q')), 'question: ' + await p.textContent('.q'));
  // nobody has a phone of their own: the list asks who's guessing
  check((await p.$$('[data-hand]')).length === 3, 'three to hand to');
  await p.click('[data-hand]:has-text("Amy")');
  await type(p, '4½');
  check((await p.textContent('.gshow')) === '4.5', 'half key: ' + await p.textContent('.gshow'));
  await shot(p, 'bfs-keypad');
  await p.click('[data-k=lock]');
  check(/Pass the phone on/.test(await p.textContent('#stage')), 'locked, pass it on');
  check(!/4\.5/.test(await p.textContent('#stage')), 'guess hidden after locking');
  await p.click('[data-a=ok]');
  await p.click('[data-hand]:has-text("Ben")'); await type(p, '5.07'); // one decimal only → 5.0
  check((await p.textContent('.gshow')) === '5.0', 'one decimal place: ' + await p.textContent('.gshow'));
  await p.click('[data-k=lock]'); await p.click('[data-a=ok]');
  check(/2 of 3 in/.test(await p.textContent('#stage')), 'count in');
  check(await p.isVisible('text=Measure now without waiting'), 'can measure early');
  await p.click('[data-hand]:has-text("Cal")'); await type(p, '12'); await p.click('[data-k=lock]'); await p.click('[data-a=ok]');
  await shot(p, 'bfs-measure', true);
  await measureCm(p, (4.5 * u.in * 2.54).toFixed(3));
  const ranks = await p.$$eval('.rank li', ls => ls.map(l => l.textContent));
  check(/Amy.*Bullseye.*\+10/.test(ranks[0]) && /Ben.*\+3/.test(ranks[1]) && /Cal.*\+2/.test(ranks[2]), 'reveal order: ' + ranks.join(' | '));
  check(/4\.5/.test(await p.textContent('.answer .n')), 'answer in units');
  await shot(p, 'bfs-reveal', true);
  // fix the measurement and reveal again in feet and inches
  await p.click('[data-a=remeasure]');
  await p.click('[data-mode=in]');
  const inches = 5 * u.in, ft = Math.floor(inches / 12), inch = Math.floor(inches - ft * 12), eighth = Math.round((inches - ft * 12 - inch) * 8);
  await p.fill('#mft', String(ft)); await p.fill('#min', String(inch));
  if (eighth > 0 && eighth < 8) await p.selectOption('#mfr', String(eighth));
  await p.click('[data-a=reveal]'); await p.waitForSelector('.answer');
  const r2 = await p.$$eval('.rank li', ls => ls.map(l => l.textContent));
  check(/Ben.*\+10/.test(r2[0]), 'ben bullseye after fixing: ' + r2.join(' | '));
  await p.click('[data-a=next]');
  check(/Ben picks/.test(await p.textContent('#sub')), 'Ben picks next');
  const tot = await p.$$eval('.sc', s => s.map(x => x.textContent.replace(/\s+/g, ' ').trim()));
  check(tot.join(',') === 'Amy 3,📏 Ben 10,Cal 2', 'totals: ' + tot);

  /* turns 2 and 3 → final */
  for (const item of ['the couch', 'Mom’s mug']) {
    await pickAndSpin(p, item);
    for (const n of ['Amy', 'Ben', 'Cal']) { await p.click('[data-hand]:has-text("' + n + '")'); await type(p, n === 'Cal' ? '3' : '1'); await p.click('[data-k=lock]'); await p.click('[data-a=ok]'); }
    const gg = await G(p), uu = gg.units.find(x => x.id === gg.cur.unit);
    await measureCm(p, (3 * uu.in * 2.54).toFixed(3));
    if (item === 'Mom’s mug') check(/is Mom’s mug,/.test(await p.textContent('.q')), 'no “the” before a possessive');
    await p.click('[data-a=next]');
  }
  check(/wins!/.test(await p.textContent('#top')), 'final: ' + await p.textContent('#top'));
  check(/Cal/.test(await p.textContent('.q')), 'Cal wins (3 + 10 + 10)');
  await shot(p, 'bfs-final', true);
  await p.click('[data-a=hist]'); check((await p.$$('.hist li')).length === 3, 'three past turns');
  await p.click('#histDlg [data-close]');
  // undo goes back to the last reveal
  await p.click('#menuBtn'); await p.click('#mUndo');
  check(await p.isVisible('.answer'), 'undo back to reveal');
  check(p.errs.length === 0, 'errors: ' + p.errs.join('; '));

  /* ---------------- two phones */
  const h = await mk(browser, true);
  await h.goto(B + '/banana/'); await h.evaluate(() => localStorage.clear()); await h.reload();
  await addPlayers(h, ['Hana', 'Pat']);
  await h.click('.ps-mode[data-m="1"]');
  await h.click('#startBtn');
  await h.waitForSelector('.ps-qr svg');
  check(/Nobody has joined yet/.test(await h.textContent('#psWho')), 'nobody joined yet');
  const code = (await h.textContent('.ps-code')).trim();
  check(/^[A-Z0-9]{5}$/.test(code), 'code under the QR: ' + code);
  await shot(h, 'bfs-qr');
  const b = await mk(browser);
  await b.goto(B + '/banana/?join=' + code);
  await b.waitForSelector('#psName'); await b.fill('#psName', 'Bo'); await b.click('#psJoinGo');
  check(await waitFor(h, () => /1 person has joined/.test(document.querySelector('#psWho').textContent)), 'host sees 1 joined');
  check(/Bo/.test(await h.textContent('#psWho')), 'joined names listed');
  await h.click('.ps-tabs [data-v=link]');
  check(/banana\/\?join=/.test(await h.textContent('.ps-url')), 'link view');
  await h.click('.ps-tabs [data-v=code]');
  check((await h.textContent('.ps-code')).trim() === code, 'code view');
  await shot(h, 'bfs-code');
  await h.click('.ps-tabs [data-v=qr]');
  await h.click('.ps-dlg [data-ps-close]');

  // Bo waits while Hana picks
  await b.waitForSelector('#play:not([hidden])');
  check(/Hana is picking/.test(await b.textContent('#top')), 'Bo waits for Hana');
  await h.fill('#item', 'lamp'); await h.click('[data-dim=height]');
  await h.click('[data-a=spin]'); await h.waitForSelector('[data-a=go]');
  const hu = (await G(h)).cur.unit;
  check(await waitFor(b, id => window.__bfs.game().cur.unit === id && document.querySelector('.landed') && !/Spinning/.test(document.querySelector('.landed').textContent), hu), 'Bo sees the spin');
  await h.click('[data-a=go]');
  await b.waitForSelector('#keypad');
  check(/How tall is the lamp/.test(await b.textContent('.q')), 'Bo sees the question');
  await h.waitForSelector('#keypad');
  await type(h, '2'); await h.click('[data-k=lock]');
  check(/Your guess: 2 /.test(await h.textContent('#stage')), 'host sees own guess');
  check((await h.$$('[data-hand]')).length === 1 && /Hand to Pat/.test(await h.textContent('[data-hand]')), 'hand to Pat (no phone); not Bo');
  await h.click('[data-hand]');
  check(/Hand the phone to/.test(await h.textContent('#stage')), 'hand-off screen');
  await h.click('[data-a=iam]'); await type(h, '3'); await h.click('[data-k=lock]');
  check(/Hand the phone back to Hana/.test(await h.textContent('#stage')), 'hand back');
  await h.click('[data-a=ok]');
  check(!(await h.$('#measureCard')), 'waits for Bo before measuring');
  // Bo can't see others' guesses
  check(!/\b3\b/.test(await b.textContent('#stage')), 'Bo doesn’t see guesses');
  await type(b, '9'); await b.click('[data-k=lock]');
  check(await waitFor(b, () => /3 of 3 in/.test(document.querySelector('#stage').textContent)), 'all in on Bo’s phone');
  check(await waitFor(b, () => /Hana is measuring/.test(document.querySelector('#stage').textContent)), 'Bo waits for measuring');
  await h.waitForSelector('#measureCard');
  const hg = await G(h), huu = hg.units.find(x => x.id === hg.cur.unit);
  await measureCm(h, (3 * huu.in * 2.54).toFixed(3));
  check(await waitFor(b, () => !!document.querySelector('.answer')), 'Bo sees the reveal');
  const br = await b.$$eval('.rank li', ls => ls.map(l => l.textContent));
  check(/Pat.*\+10/.test(br[0]) && /Hana.*\+3/.test(br[1]) && /Bo.*\+2/.test(br[2]), 'shared reveal: ' + br.join(' | '));
  await shot(h, 'bfs-reveal-dark', true);
  check(!(await b.$('[data-a=next]')), 'only the picker goes on');
  await h.click('[data-a=next]');
  check(await waitFor(b, () => /Pat picks/.test(document.querySelector('#sub').textContent)), 'next turn on Bo’s phone');
  // Pat has no phone, so anyone can pick for Pat
  check(!!(await b.$('#item')) && !!(await h.$('#item')), 'both phones can pick for Pat');
  check(h.errs.length === 0 && b.errs.length === 0, 'errors: ' + h.errs.concat(b.errs).join('; '));

  console.log(pass + ' passed, ' + fail + ' failed');
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
