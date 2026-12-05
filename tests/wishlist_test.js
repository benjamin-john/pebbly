// Wishlist (/wishlist/) end to end against a local Postgres, with several phones.
// Setup: sh tests/setup_db.sh wish_t; serve the repo root: python3 -m http.server 8791
// Run:   NODE_PATH=$(npm root -g) node tests/wishlist_test.js     (DB=… PORT=… SHOTS=<dir> to change; SHOTS saves screenshots)
const { chromium, devices } = require('playwright');
const { phone, rpc } = require('./pg_bridge');
const DB = process.env.DB || 'wish_t', B = 'http://localhost:' + (process.env.PORT || 8791) + '/wishlist/', SHOTS = process.env.SHOTS;
let pass = 0, fail = 0; const check = (ok, m) => ok ? pass++ : (fail++, console.log('FAIL', m));
const all = [];
async function mk(b, opts) { const p = await phone(b, devices, DB, opts); all.push(p); return p; }
async function shot(p, name, full = true) { if (SHOTS) await p.screenshot({ path: SHOTS + '/' + name + '.png', fullPage: full }); }
async function ok(p) { await p.click('dialog.dlg [data-ok]'); await p.waitForSelector('dialog.dlg', { state: 'detached' }); }
async function toastHas(p, s) { await p.waitForFunction(s => document.getElementById('toast').textContent.includes(s), s, { timeout: 8000 }); return true; }
const call = (fn, args) => { const r = rpc(DB, fn, args); return { ok: r.status === 200, body: r.body ? JSON.parse(r.body) : null }; };
const pidOf = p => p.evaluate(() => JSON.parse(localStorage.getItem('pebbly_wish_pid')));
async function join(p, name) {
  await p.waitForSelector('#pick');
  await p.fill('#joinName', name); await p.click('#joinForm button[type=submit]');
  await p.waitForSelector('[data-act=own-list]');            // everyone starts just shopping
  await p.click('[data-act=own-list]');
  await p.waitForSelector('#addItem');
}
async function addItem(p, t, u, n) {
  await p.fill('#addItem input[name=title]', t);
  await p.fill('#addItem input[name=url]', u || ''); await p.fill('#addItem textarea[name=note]', n || '');
  const before = await p.locator('#myItems li').count();
  await p.click('#addItem button[type=submit]');
  await p.waitForFunction(n => document.querySelectorAll('#myItems li').length === n, before + 1);
}
const titles = p => p.$$eval('#myItems .title', a => a.map(x => x.textContent));
async function view(p, name) { await p.click(`.tabs button:has-text("${name}")`); await p.waitForSelector('.sec-title h2'); }

(async () => {
  const b = await chromium.launch();
  /* ---- organizer creates, joins as Ann */
  const ann = await mk(b);
  await ann.goto(B);
  await shot(ann, 'home');
  await ann.fill('input[name=name]', 'Family Christmas');
  await ann.fill('textarea[name=note]', 'Around $40 each, please.');
  await ann.click('#createForm button[type=submit]');
  await ann.waitForSelector('#pick');
  const code = new URL(ann.url()).searchParams.get('g');
  check(/^[a-z0-9]{8}$/.test(code), 'group created ' + code);
  check(await ann.locator('.created').isVisible(), 'share box after create');
  check(await ann.locator('.host').isVisible(), 'organizer tools shown');
  await join(ann, 'Ann');
  await addItem(ann, 'Blue wool scarf', 'amazon.com/scarf-123', 'Size M, not itchy');
  await addItem(ann, 'Cookbook', '', '');
  await addItem(ann, 'Puzzle', 'https://example.com/puzzle', '');
  check(JSON.stringify(await titles(ann)) === JSON.stringify(['Blue wool scarf', 'Cookbook', 'Puzzle']), 'items in the order added');
  check((await ann.getAttribute('#myItems li:first-child .title a', 'href')) === 'https://amazon.com/scarf-123', 'link gets https://');
  check((await ann.textContent('#myItems li:first-child .site')).includes('amazon.com'), 'site name shown');
  check((await ann.textContent('#myItems li:first-child .inote')) === 'Size M, not itchy', 'note shown');
  check(!(await ann.$('#myItems li:nth-child(2) .title a')), 'no link: plain title');
  // reorder: Puzzle up one
  const puzzleId = await ann.getAttribute('#myItems li:nth-child(3)', 'data-id');
  await ann.click(`[data-act=up][data-id="${puzzleId}"]`);
  check(JSON.stringify(await titles(ann)) === JSON.stringify(['Blue wool scarf', 'Puzzle', 'Cookbook']), 'moved up on screen');
  check(await ann.locator('#myItems li:first-child [data-act=up]').isDisabled(), 'top item cannot move up');
  await ann.waitForTimeout(400); await ann.reload(); await ann.waitForSelector('#myItems');
  check(JSON.stringify(await titles(ann)) === JSON.stringify(['Blue wool scarf', 'Puzzle', 'Cookbook']), 'order saved');
  // bad links
  await ann.fill('#addItem input[name=title]', 'Thing'); await ann.fill('#addItem input[name=url]', 'javascript:alert(1)');
  await ann.click('#addItem button[type=submit]');
  check(await toastHas(ann, 'link doesn’t look right'), 'javascript: link refused on the page');
  await ann.fill('#addItem input[name=title]', ''); await ann.fill('#addItem input[name=url]', '');
  const annPid = await pidOf(ann);
  check(call('gated_wish_item_save', { p_code: code, p_participant: annPid, p_item: { title: 'x', url: 'javascript:alert(1)' } }).body.message === 'invalid_link', 'javascript: link refused by the database');
  check(!call('wish_get', { p_code: code, p_participant: annPid }).ok, 'plain wish_get not callable (behind gated_)');
  // edit an item
  await ann.click('#myItems li:nth-child(3) [data-act=edit-item]');
  await ann.fill('dialog.dlg textarea[name=note]', 'Any vegetarian one');
  await ann.click('dialog.dlg button[type=submit]');
  await ann.waitForSelector('dialog.dlg', { state: 'detached' });
  check((await ann.textContent('#myItems li:nth-child(3) .inote')) === 'Any vegetarian one', 'edit saved');
  // pasting text shared from a store app splits into name and link
  const sp = t => ann.evaluate(t => splitShared(t), t);
  check(JSON.stringify(await sp("ALTRA Men's Lone Peak 9 Trail Running Shoe https://a.co/d/07cUb4f2")) === JSON.stringify({ title: "ALTRA Men's Lone Peak 9 Trail Running Shoe", url: 'https://a.co/d/07cUb4f2' }), 'split: Amazon share');
  check((await sp('Amazon.com: Cozy Socks : Clothing, Shoes & Jewelry\nhttps://www.amazon.com/dp/B0X')).title === 'Cozy Socks', 'split: store boilerplate dropped');
  check((await sp('Check out this item on Etsy!\nHandmade Mug\nhttps://etsy.me/abc.')).title === 'Handmade Mug' && (await sp('x https://etsy.me/abc.')).url === 'https://etsy.me/abc', 'split: intro line and trailing dot dropped');
  check((await sp('Just a name')) === null, 'split: no link → null');
  await ann.fill('#addItem input[name=title]', "ALTRA Men's Lone Peak 9 Trail Running Shoe https://a.co/d/07cUb4f2");
  check((await ann.inputValue('#addItem input[name=title]')) === "ALTRA Men's Lone Peak 9 Trail Running Shoe" && (await ann.inputValue('#addItem input[name=url]')) === 'https://a.co/d/07cUb4f2', 'pasting into the name box splits it');
  await ann.fill('#addItem input[name=title]', ''); await ann.fill('#addItem input[name=url]', '');
  await ann.evaluate(() => { navigator.clipboard.readText = () => Promise.resolve('Lego Set 123 https://a.co/d/lego1'); });
  await ann.click('#addItem [data-act=paste-item]');
  await ann.waitForFunction(() => document.querySelector('#addItem input[name=url]').value === 'https://a.co/d/lego1');
  check((await ann.inputValue('#addItem input[name=title]')) === 'Lego Set 123', 'Paste from a store fills name and link');
  await shot(ann, 'pasted', false);
  await ann.click('#addItem button[type=submit]');
  await ann.waitForFunction(() => document.querySelectorAll('#myItems li').length === 4);
  check((await ann.getAttribute('#myItems li:nth-child(4) .title a', 'href')) === 'https://a.co/d/lego1', 'pasted item saved with its link');
  await ann.click('#myItems li:nth-child(4) [data-act=rm-item]'); await ok(ann);
  await ann.waitForFunction(() => document.querySelectorAll('#myItems li').length === 3);
  await shot(ann, 'my-list');

  /* ---- Ben and Cara join */
  const ben = await mk(b), cara = await mk(b, { colorScheme: 'dark' });
  await ben.goto(B + '?g=' + code); await cara.goto(B + '?g=' + code);
  await ben.waitForSelector('#pick');
  check(!(await ben.$('.names [data-name=Ann]')), 'picked names aren’t offered');
  check((await ben.textContent('#pick h2')).includes('What’s your name?'), 'first visit just asks for a name');
  check(!(await ben.locator('.host').count()), 'guest has no organizer tools');
  check(!(await ben.locator('.items').count()), 'no items before picking a name');
  await shot(ben, 'pick');
  await join(ben, 'Ben');
  await addItem(ben, 'Headphones', '', '');
  await view(ben, 'Ann');
  check((await ben.$$eval('.items .title', a => a.map(x => x.textContent))).join('|') === 'Blue wool scarf|Puzzle|Cookbook', 'Ben sees Ann’s list in her order');
  check((await ben.getAttribute('.items li:first-child .title a', 'target')) === '_blank', 'links open in a new tab');
  await ben.click('.items li:first-child [data-act=buy]');
  check(await toastHas(ben, 'Ann won’t see it'), 'marked as bought');
  await ben.waitForSelector('.items li.mine-buy');
  check((await ben.textContent('.items li:first-child .status')).includes('You’re getting this'), 'Ben sees his mark');
  check((await ben.textContent('.tabs')).includes('I’m getting'), 'shopping tab appears');

  await join(cara, 'Cara');
  await view(cara, 'Ann');
  check((await cara.textContent('.items li:first-child .status')).includes('Bought by Ben'), 'Cara sees it’s bought by Ben');
  check(!(await cara.$('.items li:first-child [data-act=buy]')), 'no buy button on a bought item');
  const scarf = call('gated_wish_get', { p_code: code, p_participant: await pidOf(cara) }).body.items.find(i => i.title === 'Blue wool scarf');
  check(call('gated_wish_buy', { p_code: code, p_participant: await pidOf(cara), p_item: scarf.id, p_on: true }).body.message === 'already_bought', 'second buyer refused');
  check(call('gated_wish_buy', { p_code: code, p_participant: await pidOf(cara), p_item: scarf.id, p_on: false }).body.message === 'not_your_buy', 'can’t undo someone else’s');
  check(call('gated_wish_buy', { p_code: code, p_participant: annPid, p_item: scarf.id, p_on: true }).body.message === 'own_item', 'can’t buy your own');
  await shot(cara, 'their-list-dark');

  /* ---- Dan joins just to shop: no list of his own */
  const dan = await mk(b);
  await dan.goto(B + '?g=' + code); await dan.waitForSelector('#pick');
  await dan.fill('#joinName', 'Dan'); await dan.click('#joinForm button[type=submit]');
  await dan.waitForSelector('.tabs');
  check(!(await dan.$('#addItem')) && !(await dan.$('.tabs [data-v=me]')), 'shopper has no list of his own');
  check((await dan.textContent('.sec-title h2')) === 'Ann’s list', 'shopper starts on the first list');
  await dan.click('.items li:nth-child(2) [data-act=buy]');
  await dan.waitForSelector('.items li.mine-buy');
  await shot(dan, 'shopper');
  check(call('gated_wish_item_save', { p_code: code, p_participant: await pidOf(dan), p_item: { title: 'x' } }).body.message === 'shopper_no_list', 'shopper can’t add wishes');
  await ben.reload(); await ben.waitForSelector('.tabs');
  check(!(await ben.textContent('.tabs')).includes('Dan'), 'shoppers get no tab');
  const ben2 = await mk(b); await ben2.goto(B + '?g=' + code); await ben2.waitForSelector('#pick');
  check(!(await ben2.$('.names [data-name=Dan]')), 'shoppers aren’t offered as names');

  /* ---- Ann never sees it */
  await ann.reload(); await ann.waitForSelector('#myItems');
  const annText = await ann.textContent('#app');
  check(!/Bought|getting this/.test(annText), 'Ann’s page says nothing about purchases');
  const annData = call('gated_wish_get', { p_code: code, p_participant: annPid }).body;
  const own = annData.items.filter(i => i.person === annData.me.id);
  check(own.length === 3 && own.every(i => !('bought' in i) && !('buyer' in i) && !('by_me' in i)), 'wish_get leaves out purchases on your own items');
  check(annData.items.some(i => i.title === 'Headphones' && i.bought === false), 'Ann sees others’ purchase status');
  /* ---- Dan decides to make a list after all */
  await dan.click('[data-act=own-list]');
  await dan.waitForSelector('#addItem');
  await addItem(dan, 'Fishing lure', '', '');
  check((await ben.reload(), await ben.waitForSelector('.tabs'), (await ben.textContent('.tabs')).includes('Dan')), 'Dan’s list shows once he makes one');

  /* ---- Ann removes the bought scarf: hidden from her, still on Ben's list */
  await ann.click(`#myItems li:first-child [data-act=rm-item]`); await ok(ann);
  await ann.waitForFunction(() => document.querySelectorAll('#myItems li').length === 2);
  await ben.reload(); await ben.waitForSelector('.tabs');
  await view(ben, 'I’m getting');
  check((await ben.textContent('.items')).includes('took it off the list'), 'buyer still sees a removed item');
  await view(cara, 'Ann'); await cara.reload(); await cara.waitForSelector('.tabs'); await view(cara, 'Ann');
  check((await cara.$$eval('.items .title', a => a.map(x => x.textContent))).includes('Blue wool scarf'), 'removed but bought stays visible to others');
  await shot(ben, 'shopping');
  // Ben undoes: the removed item is gone for good
  await ben.click('[data-act=unbuy]');
  await toastHas(ben, 'Unmarked');
  check(!call('gated_wish_get', { p_code: code, p_participant: await pidOf(cara) }).body.items.some(i => i.title === 'Blue wool scarf'), 'undo on a removed item deletes it');

  /* ---- organizer: remove Cara, free up Ben */
  await ann.reload(); await ann.waitForSelector('.host');
  await ann.click('[data-act=rmperson][data-name=Cara]'); await ok(ann);
  await ann.waitForFunction(() => !document.querySelector('[data-act=rmperson][data-name=Cara]'));
  await ann.click('[data-act=reset][data-name=Ben]'); await ok(ann);
  await ben.reload(); await ben.waitForSelector('#pick');
  check(await ben.locator('.names [data-name=Ben]').isVisible(), 'freed name is offered again');
  await ben.fill('#joinName', 'ben'); await ben.click('#joinForm button[type=submit]');
  await ben.waitForSelector('#addItem');
  check((await ben.textContent('#myItems')).includes('Headphones'), 'typing your own name gets your list back');
  await shot(ann, 'organizer');

  for (const p of all) check(!p.errs.length, 'page errors: ' + p.errs.join('; '));
  console.log(`${pass} passed, ${fail} failed`);
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
