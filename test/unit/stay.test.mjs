// A hub that stays: what the system is told about it, and what of it is copied. (For real: hub/test/stays.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandFor, copyTo, lastingNode, packagesFor, plistFor, unitsFor } from '../../hub/stay.mjs';

const folder = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stay-')); t.after(() => fs.rmSync(dir, { recursive: true })); return dir; };
const put = (dir, files) => { for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); } };

test('the hub runs as whoever has set it up, and only the part for the Wi-Fi as root, and only if there is one', () => {
  const its = { user: 'pi', node: '/usr/bin/node', state: '/home/pi/my "hub" 100%' }, plain = unitsFor({ ...its, wifi: false }), wifi = unitsFor({ ...its, wifi: true });
  assert.deepEqual(Object.keys(plain), ['pair2peer-hub.service']);
  assert.deepEqual(Object.keys(wifi), ['pair2peer-hub.service', 'pair2peer-hub-wifi.socket', 'pair2peer-hub-wifi@.service']);
  const [hub, socket, part] = Object.values(wifi);
  assert.match(hub, /^User=pi$/m);
  assert.ok(hub.includes('ExecStart="/usr/bin/node" "/usr/local/lib/pair2peer-hub/pair2peer-hub.mjs" --state "/home/pi/my \\"hub\\" 100%%"\n'), hub);
  assert.match(socket, /^SocketUser=pi\nSocketMode=0600\nRemoveOnStop=yes\nAccept=yes$/m);
  assert.doesNotMatch(part, /User=/);
  assert.match(part, /pair2peer-wifi\.mjs"\nStandardInput=socket\nStandardOutput=socket$/m);
});

test('likewise for a Mac and for Windows', () => {
  const node = lastingNode('/opt/homebrew/Cellar/node@22/22.11.0/bin/node'), plist = plistFor({ user: 'x', node, state: '/Users/x/a & b' });
  assert.equal(lastingNode('/usr/local/bin/node'), '/usr/local/bin/node');
  assert.ok(plist.includes('<key>UserName</key><string>x</string>'), plist);
  assert.ok(plist.includes('<array><string>/opt/homebrew/opt/node@22/bin/node</string><string>/Users/x/a &#38; b/program/pair2peer-hub.mjs</string><string>--state</string><string>/Users/x/a &#38; b</string></array>'), plist);
  assert.equal(commandFor({ node: 'C:\\Program Files\\nodejs\\node.exe', state: 'C:\\Users\\x y\\hub' }), 'conhost.exe --headless "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\x y\\hub\\program\\pair2peer-hub.mjs" --state "C:\\Users\\x y\\hub" --stays');
});

test('it takes along what it needs, wherever npm has put that, and nothing else', t => {
  const dir = folder(t), pack = (more = {}) => JSON.stringify({ version: '1.0.0', ...more }), hub = 'x/node_modules/pair2peer-hub';
  put(dir, {
    [`${hub}/package.json`]: pack({ dependencies: { lib: '1' } }), [`${hub}/pair2peer-hub.mjs`]: 'hub', [`${hub}/pair2peer-wifi.mjs`]: 'wifi', [`${hub}/app/index.html`]: 'app', [`${hub}/README.md`]: 'read me',
    'x/node_modules/lib/package.json': pack({ dependencies: { deep: '1' }, optionalDependencies: { '@lib/linux': '1', '@lib/windows': '1' } }), 'x/node_modules/lib/index.js': 'lib', 'x/node_modules/lib/node_modules/deep/package.json': pack(), 'x/node_modules/lib/node_modules/deep/index.js': 'deep',
    'x/node_modules/@lib/linux/package.json': pack(), 'x/node_modules/@lib/linux/lib.node': 'binary', 'x/node_modules/other/package.json': pack(),
  });
  const from = path.join(dir, hub), to = path.join(dir, 'to');
  assert.deepEqual([...packagesFor(from, ['lib'])].map(([name, at]) => [name, path.relative(dir, at)]), [['lib', 'x/node_modules/lib'], ['deep', 'x/node_modules/lib/node_modules/deep'], ['@lib/linux', 'x/node_modules/@lib/linux']]);
  put(to, { 'old.txt': 'from the last time' });
  copyTo(to, from);
  assert.deepEqual(fs.readdirSync(to, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => path.relative(to, path.join(f.parentPath, f.name))).sort(),
    ['app/index.html', 'node_modules/@lib/linux/lib.node', 'node_modules/@lib/linux/package.json', 'node_modules/deep/index.js', 'node_modules/deep/package.json', 'node_modules/lib/index.js', 'node_modules/lib/package.json', 'package.json', 'pair2peer-hub.mjs', 'pair2peer-wifi.mjs']);
});
