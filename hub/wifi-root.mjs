// The part of the hub that runs as root, and all that it does is to make the hub's own Wi-Fi (wifi.mjs). The hub starts it with sudo, and tells it on its first line what to make. When the hub ends, however
// that comes about, so does this, and takes the Wi-Fi with it.
//
// It says how it goes in lines of JSON: { up: device }, { down: text, code }. And it's told one more thing: { again: mac }, have this phone join once more.

import readline from 'node:readline';
import { openWifi } from './wifi.mjs';

const CHECK_MS = 15000;
const say = what => process.stdout.write(`${JSON.stringify(what)}\n`);
// Ctrl+C reaches this, too. The hub says goodbye to everybody first.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});
process.stdout.on('error', () => {});

const input = readline.createInterface({ input: process.stdin });
const ended = new Promise(resolve => input.once('close', resolve)), first = await Promise.race([new Promise(resolve => input.once('line', resolve)), ended]);
if (first) {
  try {
    const wifi = await openWifi(JSON.parse(first));
    say({ up: wifi.device });
    input.on('line', line => { const { again } = JSON.parse(line); if (/^([\da-f]{2}:){5}[\da-f]{2}$/i.test(again)) wifi.again(again); });
    let failed = 0;
    const timer = setInterval(async () => { if (await wifi.check()) failed = 0; else if (++failed > 3) say({ down: 'It went off, and doesn\'t come back.' }); }, CHECK_MS);
    await ended;
    clearInterval(timer);
    await wifi.close();
  } catch (err) { say({ down: err.message, code: err.code ?? null }); }
}
process.exit();
