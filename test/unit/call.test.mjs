import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Call, enoughFor } from '../../src/call/call.js';

const tick = (ms = 1) => new Promise(r => setTimeout(r, ms));
const until = async (is, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await tick()) if (is()) return true; return false; };

class Track extends EventTarget {
  enabled = true;
  readyState = 'live';
  constructor(kind, of) { super(); Object.assign(this, { kind, of }); }
  stop() { this.readyState = 'ended'; }
  end() { this.stop(); this.dispatchEvent(new Event('ended')); }
}
class Stream {
  constructor(...tracks) { this.tracks = tracks; }
  getTracks() { return [...this.tracks]; }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video'); }
  addTrack(t) { this.tracks.push(t); }
  removeTrack(t) { this.tracks = this.tracks.filter(x => x !== t); }
}

// Devices that all know each other. Each has a `call`, and `lines` with what it sends and gets: both ends of a line find
// each other by the messages that they send, as the real ones do. `air.blocked`: nothing gets through.
function devices(...ids) {
  const air = { blocked: false }, all = ids.map(id => ({ id, links: [], lines: [], opened: [], rang: [] }));
  for (const d of all) {
    d.links = all.filter(o => o !== d).map(o => ({ id: o.id, name: o.id, way: null, of: o }));
    d.Link = class {
      open = true;
      limits = [];
      constructor({ signal, onStream, onState, most }) { Object.assign(this, { signal, onStream, onState, most }); d.lines.push(this); }
      send(stream, kinds) { this.stream = stream; this.kinds = kinds; this.signal({ sdp: { type: 'offer', sdp: 'o', from: this } }); }
      receive({ sdp }) {
        if (!sdp || !this.open) return;
        if (sdp.type === 'offer') {
          this.other = sdp.from;
          this.onStream?.(sdp.from.stream);
          return this.signal({ sdp: { type: 'answer', sdp: 'a', from: this } });
        }
        this.other = sdp.from;
        setTimeout(() => { for (const end of [this, this.other]) if (end.open) end.onState(air.blocked ? 'failed' : 'connected'); });
      }
      replace(track, kind) { this.replaced = [track, kind]; return Promise.resolve(); }
      limit(most) { this.limits.push(most); return Promise.resolve(); }
      close() { this.open = false; }
    };
    d.call = new Call({
      links: () => d.links,
      send: (msg, link) => { for (const l of link ? [link] : d.links) if (d.links.includes(l)) queueMicrotask(() => { const back = l.of.links.find(x => x.of === d); if (back && l.of.call.receive(back, msg) === 'ringing') l.of.rang.push(d.id); }); },
      open({ audio, video }) {
        if (d.refuses) return Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
        const stream = new Stream(...(audio ? [new Track('audio')] : []), ...(video ? [new Track('video', video)] : []));
        d.opened.push(...stream.tracks);
        return Promise.resolve(stream);
      },
      Link: d.Link,
    });
    d.open = () => d.lines.filter(l => l.open).length;
    d.sees = id => d.call.members.get(id)?.stream ?? null;
    d.live = () => d.opened.filter(t => t.readyState === 'live').map(t => t.kind);
  }
  return { air, all };
}

test('whoever calls rings there, and both send to each other once they answer', async () => {
  const { all: [a, b] } = devices('a', 'b');
  await a.call.join({ video: true });
  await tick(5);
  assert.deepEqual([a.call.state, b.call.state, b.rang], ['in', 'idle', ['a']]);
  assert.deepEqual([...b.call.members.values()].map(m => [m.id, m.audio, m.video]), [['a', true, true]]);
  assert.equal(a.lines.length + b.lines.length, 0, 'nothing goes out before they answer');
  await b.call.join({ video: false });
  assert.ok(await until(() => a.sees('b') && b.sees('a')));
  assert.equal(b.sees('a'), a.call.stream);
  assert.equal(a.call.members.get('b').video, false);
  assert.deepEqual(a.lines[0].kinds, ['audio', 'video'], 'there may be a picture later');
  assert.deepEqual(a.rang, []);

  a.call.leave();
  await tick(5);
  assert.deepEqual([a.open(), b.open(), a.live(), b.call.members.size, b.call.state], [0, 0, [], 0, 'in']);
  await a.call.join({ video: true });
  assert.ok(await until(() => a.sees('b') && b.sees('a')), 'and in again');
  assert.deepEqual(b.rang, ['a'], 'no ringing for who is in it');
});

test('both call at the same moment', async () => {
  const { all: [a, b] } = devices('a', 'b');
  await Promise.all([a.call.join({ video: true }), b.call.join({ video: true })]);
  assert.ok(await until(() => a.sees('b') && b.sees('a')));
  await tick(20);
  assert.deepEqual([a.rang, b.rang], [[], []]);
  assert.deepEqual([a.open(), b.open()], [2, 2], 'one each way');
});

test('not now, and no microphone', async () => {
  const { all: [a, b, c] } = devices('a', 'b', 'c');
  await a.call.join({ video: true });
  await tick(5);
  b.call.refuse();
  await tick(5);
  assert.deepEqual([a.call.refused, b.call.refused, c.call.refused], [['b'], [], []]);
  await b.call.join({ video: true });
  await tick(5);
  assert.deepEqual(a.call.refused, [], 'they thought better of it');

  c.refuses = true;
  await assert.rejects(c.call.join({ video: true }), { name: 'NotAllowedError' });
  assert.equal(c.call.state, 'idle');
  await tick(5);
  assert.equal(a.call.members.has('c'), false);
});

test('hanging up while the browser still asks', async () => {
  const { all: [a, b] } = devices('a', 'b');
  const joining = a.call.join({ video: true });
  assert.equal(a.call.state, 'starting');
  a.call.leave();
  await joining;
  await tick(5);
  assert.deepEqual([a.call.state, a.live(), b.rang], ['idle', [], []]);
});

test('sound and picture on and off, the other camera, and the screen', async () => {
  const { all: [a, b] } = devices('a', 'b');
  await a.call.join({ video: true });
  await b.call.join({ video: true });
  await until(() => a.sees('b') && b.sees('a'));
  const theirs = () => { const { audio, video, screen } = b.call.members.get('a'); return { audio, video, screen }; };
  const line = a.lines.find(l => l.stream), [first] = a.call.stream.getVideoTracks();

  a.call.mute();
  assert.equal(a.call.stream.getAudioTracks()[0].enabled, false);
  await tick(5);
  assert.deepEqual(theirs(), { audio: false, video: true, screen: false });
  a.call.mute(false);
  assert.equal(a.call.stream.getAudioTracks()[0].enabled, true);

  await a.call.show(null);
  await tick(5);
  assert.equal(first.readyState, 'ended', 'its light goes out');
  assert.deepEqual([theirs(), line.replaced], [{ audio: true, video: false, screen: false }, [null, 'video']]);
  await a.call.show('environment');
  assert.deepEqual([a.call.side, line.replaced[0].of], ['environment', 'environment']);

  await a.call.show('screen');
  await tick(5);
  assert.deepEqual(theirs(), { audio: true, video: true, screen: true });
  assert.equal(line.replaced[0].of, 'screen');
  assert.deepEqual(a.live().sort(), ['audio', 'video'], 'the camera is off now');
  assert.equal(a.call.side, 'environment');
  a.call.stream.getVideoTracks()[0].end();                 // someone tells the browser to stop it
  await tick(5);
  assert.deepEqual(theirs(), { audio: true, video: false, screen: false });

  // Who can't have a screen goes on with the camera.
  await a.call.show('user');
  a.refuses = true;
  await assert.rejects(a.call.show('screen'));
  assert.deepEqual([a.call.video, a.call.screen, a.live().sort()], [true, false, ['audio', 'video']]);
  await assert.rejects(a.call.show('environment'));
  await tick(5);
  assert.deepEqual([a.call.video, theirs().video, a.live()], [false, false, ['audio']]);
});

test('several: everyone to everyone, less for each the more there are, and one goes', async () => {
  const { all } = devices('a', 'b', 'c', 'd'), [a, b, c, d] = all;
  await a.call.join({ video: true });
  await b.call.join({ video: true });
  await until(() => a.sees('b') && b.sees('a'));
  assert.equal(a.lines.find(l => l.stream).most.video, 4_000_000);
  await c.call.join({ video: true });
  assert.ok(await until(() => all.slice(0, 3).every(x => all.slice(0, 3).every(y => x === y || x.sees(y.id)))));
  assert.equal(a.lines.find(l => l.stream).limits.at(-1).video, 1_500_000);
  assert.deepEqual([d.rang, d.call.members.size, d.lines.length], [['a'], 3, 0], 'it rings once, and gets nothing');

  // b is gone, without a word.
  for (const x of [a, c, d]) { const link = x.links.find(l => l.id === 'b'); x.links = x.links.filter(l => l !== link); x.call.left(link); }
  assert.deepEqual([...a.call.members.keys()], ['c']);
  assert.deepEqual([a.open(), c.open()], [2, 2]);
  assert.equal(a.lines.find(l => l.stream && l.open).limits.at(-1).video, 4_000_000);
});

test('someone comes back, or is new', async () => {
  const { all: [a, b] } = devices('a', 'b');
  await a.call.join({ video: true });
  await b.call.join({ video: true });
  await until(() => a.sees('b') && b.sees('a'));
  // The connection was lost, and there's another one.
  for (const x of [a, b]) x.call.left(x.links[0]);
  assert.deepEqual([a.open(), b.open()], [0, 0]);
  for (const x of [a, b]) x.call.joined(x.links[0]);
  assert.ok(await until(() => a.sees('b') && b.sees('a')));
  assert.deepEqual([a.rang, b.rang], [[], ['a']]);
  // It has started over, and doesn't know of the call any more.
  a.call.left(a.links[0]);
  b.call.leave();
  b.call.left(b.links[0]);
  await tick(5);
  a.call.joined(a.links[0]);
  await tick(5);
  assert.deepEqual(b.rang, ['a', 'a']);
});

test('a better way: the old one goes on until the new one is there', async () => {
  const { air, all: [a, b] } = devices('a', 'b');
  a.links[0].way = { relayed: true };
  await a.call.join({ video: true });
  await b.call.join({ video: true });
  await until(() => a.sees('b') && b.sees('a'));
  const [old] = a.lines.filter(l => l.stream), before = b.sees('a');
  assert.equal(old.most.video, 900_000, 'it isn\'t our own relay');
  air.blocked = true;                                      // the first try doesn't get through
  a.links[0].way = { relayed: false };
  a.call.moved(a.links[0]);
  await tick(50);
  assert.ok(old.open, 'still there');
  assert.equal(b.sees('a'), before);
  air.blocked = false;
  assert.ok(await until(() => !old.open));
  await tick(20);
  assert.equal(a.lines.filter(l => l.stream && l.open).length, 1);
  assert.equal(b.lines.filter(l => !l.stream && l.open).length, 1);
  assert.equal(a.lines.find(l => l.stream && l.open).most.video, 4_000_000);
});

test('only what makes sense', async () => {
  const { all: [a, b] } = devices('a', 'b'), link = b.links[0];
  assert.equal(b.call.receive(link, { type: 'chat' }), false);
  for (const msg of [{ type: 'call-media', id: 'x', sdp: { type: 'offer', sdp: 'o' } }, { type: 'call-no' }, { type: 'call', on: 'yes' }]) assert.equal(b.call.receive(link, msg), true);
  assert.deepEqual([b.lines.length, b.call.members.size], [0, 0]);
  await b.call.join({ video: true });
  await tick(5);
  for (const id of [undefined, 7, '', 'x'.repeat(41), 'a b']) b.call.receive(link, { type: 'call-media', id, sdp: { type: 'offer', sdp: 'o' } });
  b.call.receive(link, { type: 'call-media', id: 'stranger', sdp: { type: 'offer', sdp: 'o' } });
  assert.equal(b.lines.length, 0, 'not from someone who isn\'t in the call');
  assert.equal(a.call.state, 'idle');
});

test('how much is enough', () => {
  assert.deepEqual([1, 2, 3, 4, 7].map(n => enoughFor(n).video), [4_000_000, 1_500_000, 1_500_000, 700_000, 700_000]);
  assert.deepEqual([1, 7].map(n => enoughFor(n, { relayed: true }).video), [900_000, 700_000]);
  assert.deepEqual([1, 2, 4].map(n => enoughFor(n).smaller), [1, 1.5, 2]);
  assert.equal(enoughFor(4, { screen: true }).smaller, 1);
});
