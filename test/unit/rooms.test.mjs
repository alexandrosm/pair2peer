import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rooms, listed } from '../../src/rooms/rooms.js';

// Devices that are all linked to each other.
function meeting(...names) {
  const devices = Object.fromEntries(names.map(name => {
    const id = `id-of-${name}`, seen = [];
    const d = { id, seen, away: new Set() };
    d.links = () => names.filter(n => n !== name && !d.away.has(n) && !devices[n].away.has(name)).map(n => ({ id: `id-of-${n}`, name: n }));
    d.rooms = new Rooms({
      me: () => id, links: d.links,
      send: (msg, links) => {
        for (const l of links) {
          const to = devices[l.name], from = to.links().find(x => x.id === id), room = to.rooms.receive(from, JSON.parse(JSON.stringify(msg)));
          if (msg.type !== 'room') to.seen.push([room && (room.kind === 'one' ? room.title : room.id === 'all' ? 'all' : room.title), msg.text]);
        }
        return links.length;
      },
    });
    return [name, d];
  }));
  return devices;
}
const link = (d, name) => d.links().find(l => l.name === name);

test('rooms: what is for one device is for nobody else', () => {
  const { A, B, C } = meeting('A', 'B', 'C');
  A.rooms.with(link(A, 'B')).send({ text: 'just you' });
  A.rooms.all.send({ text: 'everyone' });
  assert.deepEqual(B.seen, [['A', 'just you'], ['all', 'everyone']]);
  assert.deepEqual(C.seen, [['all', 'everyone']]);
  assert.equal(A.rooms.all.title, 'Everyone');
});

test('rooms: some of them, whoever starts it, and the same one the next time', () => {
  const { A, B, C, D } = meeting('A', 'B', 'C', 'D');
  const room = A.rooms.some([link(A, 'C'), link(A, 'B')]);
  assert.equal(room.title, 'B and C');
  assert.equal(A.rooms.some([link(A, 'B'), link(A, 'C')]), room);
  assert.equal(A.rooms.some([link(A, 'B')]), A.rooms.with(link(A, 'B')));
  assert.equal(A.rooms.some(A.links()), A.rooms.all);
  assert.deepEqual([A, B].map(d => d.rooms.list.map(r => r.title)), [['B', 'C', 'D', 'Everyone'], ['A', 'C', 'D', 'Everyone']], 'nobody hears of it before there is something to say');
  room.send({ text: 'us three' });
  assert.deepEqual([B.seen, C.seen, D.seen], [[['A and C', 'us three']], [['A and B', 'us three']], []]);
  assert.equal(C.rooms.some([link(C, 'A'), link(C, 'B')]).id, room.id, 'it knows this one');
  C.rooms.some([link(C, 'A'), link(C, 'B')]).send({ text: 'back' });
  assert.deepEqual(A.seen, [['B and C', 'back']]);
  assert.deepEqual(A.rooms.list.map(r => r.title), ['B', 'C', 'D', 'Everyone', 'B and C']);
  assert.deepEqual(D.rooms.list.map(r => r.title), ['A', 'B', 'C', 'Everyone']);
});

test('rooms: nobody gets into one they aren\'t in', () => {
  const { A, B, D } = meeting('A', 'B', 'C', 'D');
  const room = A.rooms.some([link(A, 'B'), link(A, 'C')]);
  room.send({ text: 'just us' });
  assert.equal(B.rooms.receive(link(B, 'D'), { type: 'chat', room: room.id }), null);
  assert.equal(B.rooms.receive(link(B, 'D'), { type: 'chat', room: 'no-such-room' }), null);
  // Nor can they change it, or put someone in one they aren't in themselves.
  B.rooms.receive(link(B, 'D'), { type: 'room', id: room.id, members: [D.id, B.id] });
  assert.equal(B.rooms.receive(link(B, 'D'), { type: 'chat', room: room.id }), null);
  B.rooms.receive(link(B, 'D'), { type: 'room', id: 'made-up-by-d', members: [A.id, B.id] });
  assert.equal(B.rooms.receive(link(B, 'A'), { type: 'chat', room: 'made-up-by-d' }), null);
  for (const bad of [{}, { id: 7 }, { id: 'made-up-by-d', members: 'x' }, { id: 'made-up-by-d', members: [D.id, B.id, 5] }]) assert.equal(B.rooms.receive(link(B, 'D'), { type: 'room', ...bad }), null);
  assert.equal(B.rooms.list.length, 5);
});

test('rooms: who comes back finds what was there, and hears of the rooms again', () => {
  const { A, B, C } = meeting('A', 'B', 'C', 'D');
  const room = A.rooms.some([link(A, 'B'), link(A, 'C')]), mine = A.rooms.with(link(A, 'B'));
  mine.apps.chat = ['hi'];
  room.send({ text: 'there?' });
  A.away.add('B');
  assert.deepEqual(A.rooms.list.map(r => r.title), ['C', 'D', 'Everyone'], 'one of three is left, which is no room any more');
  assert.equal(room.send({ text: 'still there?' }), true);
  assert.deepEqual(C.seen.at(-1), ['A and B', 'still there?']);
  A.away.delete('B');
  B.rooms = new Rooms({ me: () => B.id, links: B.links, send: () => 0 });   // it was closed
  const joined = [];
  B.rooms.addEventListener('join', e => joined.push([e.detail.room.title, e.detail.link.name]));
  A.rooms.joined(link(A, 'B'));
  assert.deepEqual(joined, [['A and C', 'A']], 'so that it can ask what is going on there');
  assert.equal(B.rooms.receive(link(B, 'A'), { type: 'chat', room: room.id })?.title, 'A and C');
  assert.deepEqual(A.rooms.with(link(A, 'B')).apps.chat, ['hi']);
});

test('rooms: they count what nobody has seen', () => {
  const { A } = meeting('A', 'B', 'C');
  const heard = [], room = A.rooms.with(link(A, 'B'));
  A.rooms.addEventListener('news', ({ detail: { room, app, link, text } }) => heard.push([room.title, app, link?.name, text]));
  room.news('chat', link(A, 'B'), 'hi');
  room.news('chat', link(A, 'B'));
  room.showing = 'draw';
  room.news('draw', link(A, 'B'));
  assert.equal(room.latest, 'hi');
  assert.deepEqual([room.unread, room.anyUnread, heard], [{ chat: 2 }, 2, [['B', 'chat', 'B', 'hi'], ['B', 'chat', 'B', '']]]);
  room.seen('chat');
  assert.deepEqual([room.anyUnread, room.latest], [0, '']);
  assert.deepEqual(heard.at(-1), ['B', 'chat', undefined, undefined]);
});

test('rooms: names in a row', () => {
  assert.deepEqual([[], ['A'], ['A', 'B'], ['A', 'B', 'C']].map(listed), ['', 'A', 'A and B', 'A, B and C']);
});
