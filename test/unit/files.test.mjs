import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Files, cleanFileName } from '../../src/files/transfer.js';
import { sizeInWords } from '../../src/apps/files.js';

const tick = (ms = 1) => new Promise(r => setTimeout(r, ms));
const until = async (is, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await tick()) if (is()) return true; return false; };

// Channels that both ends make by themselves, with the same number. Each keeps what waits to go out, as a browser does.
class Channel extends EventTarget {
  readyState = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  most = 0;
  open() { this.readyState = 'open'; this.dispatchEvent(new Event('open')); }
  send(data) {
    if (this.readyState !== 'open') throw new Error('not open');
    const copy = data.slice().buffer;
    this.bufferedAmount += copy.byteLength;
    this.most = Math.max(this.most, this.bufferedAmount);
    setTimeout(() => {
      const before = this.bufferedAmount;
      this.bufferedAmount -= copy.byteLength;
      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.dispatchEvent(new Event('bufferedamountlow'));
      if (this.other.readyState === 'open') this.other.dispatchEvent(Object.assign(new Event('message'), { data: copy }));
    });
  }
  close(quietly = null) { for (const c of [this, this.other]) if (c && c.readyState !== 'closed') { c.readyState = 'closed'; if (c !== quietly) queueMicrotask(() => c.dispatchEvent(new Event('close'))); } }
}
function connection() {
  const ends = [new Map(), new Map()], all = [];
  return [0, 1].map(i => ({
    all,
    createDataChannel(label, { negotiated, id }) {
      assert.ok(negotiated && !ends[i].has(id), 'each number once');
      const c = new Channel();
      ends[i].set(id, c);
      all.push(c);
      c.addEventListener('close', () => { for (const e of ends) e.delete(id); });
      const other = ends[1 - i].get(id);
      if (other) { Object.assign(c, { other }); other.other = c; setTimeout(() => { c.open(); other.open(); }); }
      return c;
    },
    // Whoever closes the connection isn't told that its channels are closed.
    close() { for (const c of [...all]) c.close(c); },
  }));
}

// Devices that are all linked. `lines`: to cut one, and to see what went over it.
function devices(...ids) {
  const all = ids.map(id => ({ id, links: [], heard: [] }));
  const lines = [];
  for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) {
    const [pa, pb] = connection();
    a.links.push({ id: b.id, pc: pa });
    b.links.push({ id: a.id, pc: pb });
    lines.push({ of: [a, b], cut(by) { (by === b ? pb : pa).close(); a.links = a.links.filter(l => l.id !== b.id); b.links = b.links.filter(l => l.id !== a.id); },
      again() { const [x, y] = connection(); a.links.push({ id: b.id, pc: x }); b.links.push({ id: a.id, pc: y }); a.files.joined(a.links.at(-1)); b.files.joined(b.links.at(-1)); } });
  }
  for (const d of all) d.files = new Files({ links: () => d.links, me: () => d.id, send: (msg, link) => { for (const l of link ? [link] : d.links) { const to = all.find(x => x.id === l.id), from = to.links.find(x => x.id === d.id); d.heard.push(msg.type); if (from) setTimeout(() => to.files.receive(from, JSON.parse(JSON.stringify(msg)))); } } });
  return { all, lines };
}
const file = (name, size, type = '') => new File([randomBytes(size)], name, { type });
const items = d => [...d.files.theirs.values()].flatMap(b => b.items);
const same = async (a, b) => Buffer.from(await a.arrayBuffer()).equals(Buffer.from(await b.arrayBuffer()));

test('files: offered to all, fetched by who wants them, one after the other, and they arrive as they were', async () => {
  const { all: [a, b, c] } = devices('aa', 'bb', 'cc'), sent = [file('one.jpg', 200000, 'image/jpeg'), file('two.bin', 9_500_000), file('empty.txt', 0, 'text/plain')];
  a.files.offer(sent);
  await until(() => items(b).length === 3 && items(c).length === 3);
  assert.deepEqual(items(b).map(i => [i.about.name, i.size, i.state]), [['one.jpg', 200000, 'offered'], ['two.bin', 9_500_000, 'offered'], ['empty.txt', 0, 'offered']]);
  await tick(20);
  assert.ok(!a.heard.includes('file-get') && a.links[0].pc.all.length === 0, 'nothing goes out before somebody wants it');
  b.files.get(...items(b));
  c.files.get(items(c)[0]);
  assert.ok(await until(() => items(b).every(i => i.state === 'here') && items(c)[0].state === 'here'));
  for (const [i, f] of sent.entries()) assert.ok(await same(f, items(b)[i].file), f.name);
  assert.ok(await same(sent[0], items(c)[0].file));
  assert.equal(items(c)[1].state, 'offered');
  assert.deepEqual(items(b).map(i => i.file.type), ['image/jpeg', 'application/octet-stream', 'text/plain']);
  const [batch] = a.files.ours.values();
  await until(() => batch.got.get(0)?.size === 2 && batch.got.size === 3);
  assert.deepEqual([0, 1, 2].map(no => [...batch.got.get(no) ?? []].sort().join()), ['bb,cc', 'bb', 'bb']);
  assert.ok(Math.max(...a.links.flatMap(l => l.pc.all.map(x => x.most))) < 5e6, 'no more waits to go out than it should');
  assert.ok(a.links.every(l => l.pc.all.every(x => x.readyState === 'closed')), 'and no channel stays open');
});

test('files: stopped, lost and found again: it goes on where it was', async () => {
  const { all: [a, b], lines: [line] } = devices('aa', 'bb'), sent = file('film.mkv', 12_000_000);
  a.files.offer([sent]);
  await until(() => items(b).length === 1);
  const [item] = items(b);
  b.files.get(item);
  await until(() => item.done > 1e6);
  b.files.stop(item);
  await tick(30);
  const at = item.done;
  assert.ok(at < sent.size && item.state === 'stopped');
  await tick(30);
  assert.equal(item.done, at);
  b.files.get(item);
  await until(() => item.done > at);
  line.cut(b);
  assert.ok(await until(() => item.state === 'waiting'));
  assert.ok(item.done >= at && item.done < sent.size);
  await tick(1100);
  assert.equal(item.state, 'waiting', 'for as long as the other one is away');
  line.again();
  assert.ok(await until(() => item.state === 'here'));
  assert.ok(await same(sent, item.file));
  assert.equal(items(b).length, 1, 'the offer that came again is the same one');
});

test('files: taken back, moved away, or never there', async () => {
  const { all: [a, b] } = devices('aa', 'bb'), sent = file('a.bin', 40_000_000);
  a.files.offer([sent, file('b.bin', 10)]);
  await until(() => items(b).length === 2);
  b.files.get(...items(b));
  await until(() => items(b)[0].done > 100000);
  a.files.forget([...a.files.ours.keys()][0]);
  assert.ok(await until(() => items(b).every(i => i.state === 'gone')));
  await tick(20);
  assert.equal(items(b)[0].channel, null);
  // Somebody deletes it between picking and sending.
  const lost = file('lost.bin', 1000);
  lost.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) });
  a.files.offer([lost]);
  await until(() => items(b).length === 3);
  b.files.get(items(b)[2]);
  assert.ok(await until(() => items(b)[2].state === 'gone'));
  assert.equal(a.files.offer([]), null);
});

test('files: what other devices say is not taken at its word', async () => {
  const { all: [a, b] } = devices('aa', 'bb'), from = b.links[0];
  const id = 'offer-12345';
  for (const bad of [{}, { id }, { id, list: [] }, { id: '../x', list: [{}] }, { id, list: Array(201).fill({ name: 'x', size: 1 }) }, { id: 5, list: [{}] }]) assert.equal(b.files.receive(from, { type: 'files', ...bad }), null);
  const offer = b.files.receive(from, { type: 'files', id, list: [{ name: '../../etc/passwd\u202egnp.exe', size: -5, mime: 'text/html' }, null, { name: 'x'.repeat(500), size: 1e20 }] });
  assert.equal(offer.items.length, 3);
  assert.ok(offer.items.every(i => !/[/\\\u202e]/.test(i.about.name) && i.about.name.length <= 120 && i.about.name.length > 0));
  assert.equal(offer.items[0].size, 0);
  assert.equal(b.files.receive(from, { type: 'files', id, list: [{ name: 'again', size: 1 }] }), null, 'the same offer again changes nothing');
  // Someone else can't end it, and asking for nonsense opens nothing.
  b.files.receive({ id: 'cc' }, { type: 'file-stop', id, no: 0 });
  assert.equal(offer.items[0].state, 'offered');
  const [mine] = [a.files.offer([file('mine', 100)])];
  for (const ask of [{ no: 0, from: 0, channel: 5 }, { no: 0, from: -1, channel: 300 }, { no: 0, from: 101, channel: 300 }, { no: 0, from: 0.5, channel: 300 }, { no: 0, from: 0, channel: 5000 }]) a.files.receive(a.links[0], { type: 'file-get', id: mine.id, ...ask });
  await tick(20);
  assert.equal(a.links[0].pc.all.length, 0);
  a.files.receive(a.links[0], { type: 'file-got', id: mine.id, no: 7 });
  assert.equal(mine.got.size, 0);
});

test('files: names and sizes for people', () => {
  assert.deepEqual(['a/b\\c:d', '.htaccess', '', null, 'Übung.pdf', 'x\u0000y'].map(cleanFileName), ['a_b_c_d', '_htaccess', 'file', 'file', 'Übung.pdf', 'x_y']);
  assert.deepEqual([0, 1, 999, 1000, 38200, 999499, 999500, 3.44e6, 9.94e6, 9.96e6, 62e6, 999.6e6, 4.7e9].map(sizeInWords), ['0 KB', '1 KB', '1 KB', '1 KB', '39 KB', '1000 KB', '1.0 MB', '3.4 MB', '9.9 MB', '10 MB', '62 MB', '1.0 GB', '4.7 GB']);
});
