// A hub that stays: it starts with the computer, and again if it ever ends. For that it gets a place of its own, since npx may clear away what it has fetched. What it's started with is in options.json in its
// folder (cli.mjs).
//
//   Linux     a service of systemd. Setting that up takes an administrator, once. It then runs as whoever has set it up, and the part that makes a Wi-Fi as root, whenever the hub asks for it (wifi-root.mjs)
//   macOS     launchd, as soon as that person signs in
//   Windows   likewise, from the registry

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';

const NAME = 'pair2peer-hub', WIFI = `${NAME}-wifi`, LABEL = `io.github.alexandrosm.${NAME}`, WEB = 'https://github.com/alexandrosm/pair2peer/blob/master/hub/README.md';
const LIB = `/usr/local/lib/${NAME}`, UNITS = '/etc/systemd/system', PROGRAM = `${NAME}.mjs`, AS_ROOT = 'pair2peer-wifi.mjs';
/** Where the part that makes a Wi-Fi listens, if it has been set up. */
export const SOCKET = `/run/${WIFI}.sock`;
/** How the hub knows that it has been started like this. */
export const STAYS = 'PAIR2PEER_HUB_STAYS';

// ---------- its files ----------

/** The packages that these need, and those that they need, wherever npm has put them: name -> folder. Some are only for other systems, and then they aren't there. */
export function packagesFor(from, names, found = new Map()) {
  for (const name of names) {
    let dir = from;
    while (!fs.existsSync(path.join(dir, 'node_modules', name, 'package.json')) && dir !== path.dirname(dir)) dir = path.dirname(dir);
    const at = path.join(dir, 'node_modules', name);
    if (found.has(name) || !fs.existsSync(path.join(at, 'package.json'))) continue;
    found.set(name, at);
    const { dependencies = {}, optionalDependencies = {} } = JSON.parse(fs.readFileSync(path.join(at, 'package.json'), 'utf8'));
    packagesFor(at, Object.keys({ ...dependencies, ...optionalDependencies }), found);
  }
  return found;
}
/** Puts a copy of the program in `to`, with all that it needs. `from`: where it is now. */
export function copyTo(to, from) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  for (const name of [PROGRAM, AS_ROOT, 'package.json', 'app']) fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true });
  const { dependencies } = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
  for (const [name, dir] of packagesFor(from, Object.keys(dependencies))) fs.cpSync(dir, path.join(to, 'node_modules', name), { recursive: true, filter: at => path.relative(dir, at).split(path.sep)[0] !== 'node_modules' });
}

// ---------- Linux ----------

const asRoot = lines => {
  const isRoot = process.getuid() === 0, { status, error } = spawnSync(isRoot ? 'sh' : 'sudo', [...isRoot ? [] : ['sh'], '-s'], { input: `set -e\n${lines.join('\n')}\n`, stdio: ['pipe', 'inherit', 'inherit'] });
  if (error || status) throw new Error(error?.code === 'ENOENT' ? 'That takes an administrator, and there\'s no sudo here. Do it as root.' : 'That didn\'t work. It takes an administrator.');
};
/** Runs `make(dir)` with a folder that is gone afterwards. */
const inBetween = make => { const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-`)); try { return make(tmp); } finally { fs.rmSync(tmp, { recursive: true, force: true }); } };
const sh = text => `'${text.replaceAll("'", "'\\''")}'`;
const quoted = text => `"${text.replace(/[\\"]/g, '\\$&').replaceAll('%', '%%')}"`;
/** What systemd has to know, as name -> text. */
export function unitsFor({ user, node, state, wifi }) {
  const units = { [`${NAME}.service`]: `[Unit]
Description=pair2peer hub
Documentation=${WEB}
After=network.target NetworkManager.service

[Service]
User=${user}
Environment=${STAYS}=1
ExecStart=${quoted(node)} ${quoted(`${LIB}/${PROGRAM}`)} --state ${quoted(state)}
Restart=always
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=${quoted(state)}

[Install]
WantedBy=multi-user.target
` };
  // The hub calls that one, and nobody else can. Then it's there for as long as the line is up.
  return wifi ? { ...units, [`${WIFI}.socket`]: `[Unit]
Description=For the Wi-Fi of the pair2peer hub
Documentation=${WEB}

[Socket]
ListenStream=${SOCKET}
SocketUser=${user}
SocketMode=0600
RemoveOnStop=yes
Accept=yes

[Install]
WantedBy=sockets.target
`, [`${WIFI}@.service`]: `[Unit]
Description=Makes the Wi-Fi of the pair2peer hub
Documentation=${WEB}
CollectMode=inactive-or-failed

[Service]
ExecStart=${quoted(node)} ${quoted(`${LIB}/${AS_ROOT}`)}
StandardInput=socket
StandardOutput=socket
StandardError=journal
` } : units;
}
const ALL = [`${NAME}.service`, `${WIFI}.socket`, `${WIFI}@.service`];
const gone = `systemctl disable --now ${ALL[0]} ${ALL[1]} >/dev/null 2>&1 || true\nrm -f ${ALL.map(name => `${UNITS}/${name}`).join(' ')}`;
/** Is this something that only root could have changed? Root shouldn't run anything else. */
const isRoots = file => { const { uid, mode } = fs.statSync(file); return uid === 0 && !(mode & 0o022); };

const linux = {
  able: () => fs.existsSync('/run/systemd/system') || 'For that it needs systemd, and this computer hasn\'t got it.',
  install: ({ from, state, wifi }) => inBetween(tmp => {
    const node = isRoots(process.execPath) ? process.execPath : `${LIB}/node`, files = path.join(tmp, NAME);
    copyTo(files, from);
    if (node !== process.execPath) fs.cpSync(process.execPath, path.join(files, 'node'), { dereference: true });
    for (const [name, text] of Object.entries(unitsFor({ user: os.userInfo().username, node, state, wifi }))) fs.writeFileSync(path.join(tmp, name), text);
    asRoot([
      gone, `rm -rf ${LIB}`, `mkdir -p ${path.dirname(LIB)}`, `cp -R ${sh(files)} ${LIB}`, `chown -R 0:0 ${LIB}`, `chmod -R u=rwX,go=rX ${LIB}`,
      `for unit in ${sh(tmp)}/*.service ${sh(tmp)}/*.socket; do [ -e "$unit" ] && install -m 644 -o 0 -g 0 "$unit" ${UNITS}/ || true; done`,
      'systemctl daemon-reload', ...wifi ? [`systemctl enable --now ${WIFI}.socket 2>/dev/null`] : [], `systemctl enable --now ${NAME}.service 2>/dev/null`,
    ]);
  }),
  uninstall() { asRoot([gone, `rm -rf ${LIB}`, 'systemctl daemon-reload']); },
  isThere: () => fs.existsSync(`${UNITS}/${NAME}.service`),
  log: `journalctl -u ${NAME}`,
};

// ---------- macOS ----------

const own = state => path.join(state, 'program'), logOf = state => path.join(state, 'log.txt');
const plist = () => path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`), escaped = text => text.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`);
/** Homebrew has every version of Node in a folder of its own, and takes that away when there's a newer one. This path stays. */
export const lastingNode = at => at.replace(/\/Cellar\/([^/]+)\/[^/]+\//, '/opt/$1/');
export const plistFor = ({ node, state }) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${[node, path.join(own(state), PROGRAM), '--state', state].map(text => `<string>${escaped(text)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key><dict><key>${STAYS}</key><string>1</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${escaped(logOf(state))}</string>
  <key>StandardErrorPath</key><string>${escaped(logOf(state))}</string>
</dict>
</plist>
`;
const launchctl = (...args) => spawnSync('launchctl', args, { stdio: 'ignore' }).status === 0, mine = () => `gui/${process.getuid()}`;
const macos = {
  able: () => launchctl('print', mine()) || 'On a Mac, somebody has to be signed in at its screen for that.',
  install({ from, state }) {
    this.uninstall({ state });
    copyTo(own(state), from);
    fs.mkdirSync(path.dirname(plist()), { recursive: true });
    fs.writeFileSync(plist(), plistFor({ node: lastingNode(process.execPath), state }));
    if (!launchctl('bootstrap', mine(), plist())) throw new Error('That didn\'t work: this Mac doesn\'t start it.');
  },
  uninstall({ state }) {
    // It says goodbye to the phones first, and until then there can't be another one by that name.
    launchctl('bootout', `${mine()}/${LABEL}`);
    for (const end = Date.now() + 10000; launchctl('print', `${mine()}/${LABEL}`) && Date.now() < end;) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    fs.rmSync(plist(), { force: true });
    fs.rmSync(own(state), { recursive: true, force: true });
  },
  isThere: () => fs.existsSync(plist()),
};

// ---------- Windows ----------

const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', reg = (...args) => execFileSync('reg', args, { stdio: 'ignore' });
/** Windows lets nobody take away what is running. */
const endIt = () => {
  const which = `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${PROGRAM}*--stays*' }`;
  execFileSync('powershell', ['-NoProfile', '-Command', `${which} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; while (${which}) { Start-Sleep -Milliseconds 100 }`], { stdio: 'ignore', timeout: 20000 });
};
/** Without a window of its own. */
export const commandFor = ({ node, state }) => `conhost.exe --headless "${node}" "${path.win32.join(state, 'program', PROGRAM)}" --state "${state}" --stays`;
const windows = {
  able: () => true,
  install({ from, state }) {
    this.uninstall({ state });
    copyTo(own(state), from);
    reg('add', RUN, '/v', NAME, '/t', 'REG_SZ', '/d', commandFor({ node: process.execPath, state }), '/f');
    spawn(process.execPath, [path.join(own(state), PROGRAM), '--state', state, '--stays'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  },
  uninstall({ state }) {
    try { reg('delete', RUN, '/v', NAME, '/f'); } catch { /* it wasn't there */ }
    endIt();
    fs.rmSync(own(state), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  },
  isThere() { try { reg('query', RUN, '/v', NAME); return true; } catch { return false; } },
};

/** What this computer has for that: { able(), install({ from, state, wifi }), uninstall({ state }), isThere(), log }. able(): true, or why not. `log`: how to see what the hub says. */
export const stay = { linux, darwin: macos, win32: windows }[process.platform] ?? { able: () => 'That only works on Linux, a Mac and Windows.', isThere: () => false };
