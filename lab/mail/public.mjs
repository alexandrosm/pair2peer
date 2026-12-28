// Are the real servers still there that pass letters on (src/net/mail.js), and does the app get by with them? It asks each of them once, and then
// two phones that can't reach each other connect with one scan, and with one link: through these servers and the free relay.
//
//   npm run build && node lab/mail/public.mjs [rounds]        V=1 for the logs. BROWSER_PROXY=1: with the proxy of this computer
//
// Go easy on it: they are run by volunteers. It needs UDP to the internet, for the relay.
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { chromePath, cutOff, openApp, phone, sleep, startServer } from '../../test/e2e/helpers.mjs';

const rounds = Number(process.argv[2] ?? 3), server = await startServer();
const browser = await puppeteer.launch({ executablePath: chromePath(), args: ['--headless=new', '--no-sandbox', ...(process.env.BROWSER_PROXY ? [] : ['--no-proxy-server']), '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const ms = list => { const s = list.toSorted((a, b) => a - b); return `${s[s.length >> 1]} ms (${s[0]} to ${s.at(-1)})`; };

const [{ text }] = (await build({ stdin: { contents: 'import { askAll } from "./src/net/mail.js"; window.askAll = askAll;', resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife' })).outputFiles;
const page = await browser.newPage();
await page.goto(server.url);
await page.evaluate(text);
for (const { host, ms } of await page.evaluate(() => askAll())) console.log(`${ms === null ? 'no  ' : 'ok  '} ${host.padEnd(30)} ${ms === null ? 'no answer' : `our own letter was back after ${ms} ms, connecting included`}`);
await page.close();

const logs = [];
const open = async (model, url = server.url) => {
  const as = cutOff(async page => { await phone({ model })(page); await page.evaluateOnNewDocument(() => { navigator.share = async what => { window.shared = what; }; }); }), at = Date.now();
  const d = await openApp(browser, url, { as: async page => { page.on('console', m => logs.push(`${String(Date.now() % 1e6).padStart(6)} ${model} ${m.text()}`)); await as(page); } });
  return Object.assign(d, { at });
};
const until = (d, fn, timeout = 30000) => d.page.waitForFunction(fn, { timeout, polling: 10 });
const up = async (since, ...all) => { await Promise.all(all.map(d => until(d, () => pair2peer.connected))); return Date.now() - since; };
const took = { scan: [], link: [] }, ready = [], through = new Set();
for (let i = 0; i < rounds; i++) {
  try {
    let a = await open('Pixel 9'), b = await open('moto g84 5G');
    await Promise.all([a, b].map(d => until(d, () => pair2peer.mail.length > 0)));
    ready.push(Date.now() - b.at);
    const since = Date.now();
    await b.page.evaluate(c => pair2peer.accept(c), await a.page.evaluate(() => [...pair2peer.code]));
    took.scan.push(await up(since, a, b));
    for (const host of await a.page.evaluate(() => pair2peer.mail)) through.add(host);
    await until(a, () => pair2peer.members[0]?.relayed != null);
    if (!i) console.log(`     ${await a.page.evaluate(() => pair2peer.diagnostics().then(d => `${d.path}, ${d.rttMs} ms there and back`))}`);
    await Promise.all([a, b].map(d => d.context.close()));

    a = await open('Pixel 9');
    await until(a, () => pair2peer.phase === 'offering');
    await a.page.click('#cant-scan');
    await until(a, () => window.shared);
    b = await open('moto g84 5G', await a.page.evaluate(() => shared.url));
    took.link.push(await up(b.at, a, b));
    await Promise.all([a, b].map(d => d.context.close()));
  } catch (err) { console.log('NO  ', err.message); }
  await sleep(1000);
}
console.log(`${took.scan.length === rounds ? 'ok  ' : 'NO  '} one scan, no direct way: connected after ${took.scan.length ? ms(took.scan) : '-'}`);
console.log(`${took.link.length === rounds ? 'ok  ' : 'NO  '} one link: connected ${took.link.length ? ms(took.link) : '-'} after it was opened, loading the app included`);
console.log(`     the first server was there ${ms(ready)} after the app had started. Used: ${[...through].map(url => new URL(url).hostname).join(', ')}`);
if (process.env.V) console.log(logs.join('\n'));
await browser.close(); await server.close(); process.exit();
