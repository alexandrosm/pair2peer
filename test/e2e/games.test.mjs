// Table games, played by tapping like anybody would.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { enter, leaveRoom, openApp, phone, sleep, startServer, launchBrowser } from './helpers.mjs';
import { FLEET } from '../../src/games/ships.js';

let server, browser;
before(async () => { server = await startServer(); browser = await launchBrowser(); });
after(async () => { await browser?.close(); await server?.close(); });

const until = (d, fn, arg, timeout = 8000) => d.page.waitForFunction(fn, { timeout, polling: 30 }, arg);
const status = d => d.page.$eval('.game-status', el => el.textContent);
const says = (d, text) => until(d, t => document.querySelector('.game-status')?.textContent === t, text);
const close = devs => Promise.all(devs.map(d => d.context.close()));
const press = (d, text) => d.page.evaluate(t => [...document.querySelectorAll('#screen-body button')].find(b => b.textContent === t && !b.disabled).click(), text);

// These phones, all connected.
async function together(...models) {
  const devs = [];
  for (const model of models) {
    const d = await openApp(browser, server.url, { as: phone({ model }), viewport: { width: 390, height: 780, isMobile: true, hasTouch: true } });
    if (devs.length) {
      const code = await until(devs[0], () => pair2peer.phase === 'offering' && pair2peer.code?.length > 0 && [...pair2peer.code], null, 12000);
      await d.page.evaluate(c => pair2peer.accept(c), await code.jsonValue());
    }
    devs.push(d);
    for (const x of devs) await until(x, n => pair2peer.members.length === n && pair2peer.members.every(m => m.has.length), devs.length - 1, 15000);
  }
  return devs;
}
async function openGame(d, game, room = null) {
  await enter(d, 'games', room);
  await d.page.click(`[data-game="${game}"]`);
  await until(d, g => String(pair2peer.screens) === `room,games,${g}`, game);
}

test('four in a row: an invitation, a whole game, and another one', async () => {
  const [a, b] = await together('Pixel 9', 'moto g84 5G');
  await enter(b, 'draw');
  await openGame(a, 'four');
  await press(a, 'Start');
  await says(a, 'Your turn');
  await until(b, () => document.querySelector('#notices small')?.textContent === 'Wants to play Four in a row');
  await b.page.click('#notices button');
  await until(b, () => String(pair2peer.screens) === 'room,games,four');
  await says(b, 'Pixel 9\'s turn');
  assert.equal(await b.page.$$eval('.four-columns button:not([disabled])', all => all.length), 0);
  const drop = async (d, column) => { await says(d, 'Your turn'); await d.page.click(`.four-columns button:nth-child(${column + 1})`); };
  for (const column of [0, 1, 2]) { await drop(a, column); await drop(b, column); }
  // The page there is loaded again in the middle of it, as an update does.
  await b.page.reload();
  await until(a, () => /No connection to the moto g84 5G any more/.test(document.querySelector('#link-status').textContent) && !document.querySelector('#link-status').hidden);
  await until(b, () => window.pair2peer?.connected, null, 20000);
  await until(a, () => document.querySelector('#link-status').hidden && String(pair2peer.screens) === 'room,games,four', null, 3000);
  await openGame(b, 'four');
  await says(b, 'Pixel 9\'s turn');
  await drop(a, 3);
  await says(a, 'You won!');
  await says(b, 'Pixel 9 won');
  for (const d of [a, b]) assert.equal(await d.page.$$eval('.disc.won.player-0', all => all.length), 4);
  await press(b, 'Play again');       // and now the other one begins
  await says(b, 'Your turn');
  await says(a, 'moto g84 5G\'s turn');
  assert.equal(await a.page.$$eval('.disc', all => all.length), 0);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close([a, b]);
});

test('sea battle: to the end, with someone who watches', async () => {
  const devs = await together('Pixel 9', 'moto g84 5G', 'SM-S921B'), [a, b, c] = devs;
  await openGame(a, 'ships', 'Everyone');
  await says(a, 'Who plays against you?');
  await press(a, 'moto g84 5G');
  await openGame(b, 'ships', 'Everyone');
  await openGame(c, 'ships', 'Everyone');
  const fleet = d => d.page.$$eval('.sea:last-of-type .ship', all => all.length);
  for (const d of [a, b]) {
    await says(d, 'Where should your ships be? Nobody else sees this.');
    assert.equal(await fleet(d), FLEET.reduce((x, y) => x + y));
    await press(d, 'Somewhere else');
    await press(d, 'Ready');
  }
  assert.equal(await fleet(c), 0);
  await says(a, 'Your turn');
  let shots = 0;
  for (; !/won/.test(await status(a)); shots++) {
    assert.ok(shots < 128, 'it ends');
    for (const d of [a, b]) await d.page.evaluate(() => { const free = [...document.querySelectorAll('.sea button:not(:disabled)')]; free[Math.floor(Math.random() * free.length)]?.click(); });
    await sleep(25);
  }
  const winner = (await status(a)) === 'You won!' ? a : b, loser = winner === a ? b : a;
  await says(winner, 'You won!');
  await says(loser, `${winner === a ? 'Pixel 9' : 'moto g84 5G'} won`);
  await says(c, `${winner === a ? 'Pixel 9' : 'moto g84 5G'} won`);
  await until(loser, () => document.querySelectorAll('.sea button.ship').length === 14, null);    // now everyone sees where they were
  await until(c, () => document.querySelectorAll('.sea .ship').length === 28);
  assert.deepEqual(devs.flatMap(d => d.errors), []);
  await close(devs);
});

test('dice: the same for all, whoever rolls, and it goes on without someone who has left', async () => {
  const devs = await together('Pixel 9', 'moto g84 5G', 'SM-S921B'), [a, b, c] = devs;
  for (const d of [a, b]) await openGame(d, 'dice', 'Everyone');      // the third one only has to be there
  const shown = d => d.page.$$eval('.dice-table:not([data-rolling]) .die', all => all.map(el => el.getAttribute('aria-label')).join(', '));
  const landed = (d, text) => until(d, t => document.querySelector('.dice .hint').textContent.startsWith(t) && !document.querySelector('.dice-table[data-rolling]'), text);
  await until(a, () => !document.querySelector('.dice .wide').disabled);
  await press(a, '+');
  await press(a, 'Roll');
  await landed(a, 'You rolled');
  await landed(b, 'Pixel 9 rolled');
  assert.match(await shown(a), /^[1-6], [1-6], [1-6]$/);
  assert.equal(await shown(b), await shown(a));
  // At the very same moment: a little later the other one sees that they are rolling already.
  const at = Date.now() + 300;
  await Promise.all([a, b].map(d => d.page.evaluate(at => new Promise(done => setTimeout(() => done([...document.querySelectorAll('#screen-body button')].find(b => b.textContent === 'Roll').click()), at - Date.now())), at)));
  await until(a, () => document.querySelectorAll('.dice-past li').length === 2 && !document.querySelector('.dice-table[data-rolling]'));
  await until(b, () => document.querySelectorAll('.dice-past li').length === 2 && !document.querySelector('.dice-table[data-rolling]'));
  assert.equal(await shown(b), await shown(a));
  await press(b, 'Pick one of us');
  await landed(a, 'moto g84 5G let the phones choose: ');
  const chosen = await a.page.$eval('.chosen', el => el.textContent);
  assert.ok(['You', 'moto g84 5G', 'Samsung phone'].includes(chosen), chosen);

  await c.context.close();
  await until(a, () => pair2peer.members.length === 1, null, 40000);
  await until(a, () => !document.querySelector('.dice .wide').disabled);
  await press(a, 'Roll');
  await landed(a, 'You rolled');
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close([a, b]);
});

test('air hockey: the puck goes from one phone to the other, and a goal counts on both', async () => {
  const [a, b] = await together('Pixel 9', 'moto g84 5G');
  await openGame(a, 'hockey');
  assert.match(await status(a), /top edges touching/);
  await press(a, 'Start');
  await says(a, 'Waiting for moto g84 5G to open it');
  await openGame(b, 'hockey');
  await until(a, () => document.querySelector('.game-status').textContent === '');
  const box = await (await a.page.$('.hockey')).boundingBox();
  // Where the puck is, by its colour.
  const puck = () => {
    const c = document.querySelector('.hockey'), { data, width } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    let n = 0, x = 0, y = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 240 && data[i + 1] > 180 && data[i + 2] < 90) { n++; x += (i / 4) % width; y += Math.floor(i / 4 / width); }
    return n > 100 && { x: x / n / width, y: y / n / c.height };
  };
  await until(a, puck);              // whoever starts serves
  assert.equal(await b.page.evaluate(puck), false);
  // Push it over the edge, and don't defend on the other side.
  await a.page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
  await a.page.mouse.down();
  await a.page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2, { steps: 12 });
  await a.page.mouse.up();
  await until(b, puck);
  assert.equal(await a.page.evaluate(puck), false, 'it is in one place only');
  // Pushed into one's own goal it counts for the other one.
  const score = d => d.page.evaluate(() => pair2peer.rooms[0].score);
  for (let i = 0; i < 20 && String(await score(a)) === '0,0'; i++) {
    for (const d of [a, b]) {
      const at = await d.page.evaluate(puck), to = (x, y, o) => d.page.mouse.move(box.x + box.width * x, box.y + box.height * y, o);
      if (!at) continue;
      await to(at.x < 0.5 ? 0.95 : 0.05, Math.max(0.05, at.y - 0.3));   // around it, then from above
      await d.page.mouse.down();
      await sleep(250);
      await to(at.x, Math.max(0.05, at.y - 0.25), { steps: 4 });
      await sleep(150);
      await to(0.5, 0.97, { steps: 10 });
      await d.page.mouse.up();
    }
    await sleep(500);
  }
  await until(b, () => String(pair2peer.rooms[0].score) !== '0,0');
  assert.deepEqual(await score(a), await score(b));
  // Away and back again: it's served anew, by whoever let the last one in.
  await leaveRoom(b);
  await says(a, 'Waiting for moto g84 5G to open it');
  await openGame(b, 'hockey');
  await until(a, () => document.querySelector('.game-status').textContent === '');
  await sleep(300);
  assert.equal((await Promise.all([a, b].map(d => d.page.evaluate(puck)))).filter(Boolean).length, 1);
  assert.deepEqual([...a.errors, ...b.errors], []);
  await close([a, b]);
});
