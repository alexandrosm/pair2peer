// The hub's 'store' ability: what everyone has drawn outlives them. It's in the same rooms as the phones
// (src/rooms/rooms.js), and keeps what is on each sheet.

import fs from 'node:fs';
import { draw, newBoard } from '../../src/apps/canvas.js';
import { Rooms } from '../../src/rooms/rooms.js';

/** `links`, `me` and `send`: see Rooms. */
export function mountStore(file, { links, me, send }) {
  const rooms = new Rooms({ links, me, send });
  let kept = {};                 // id of a room -> its strokes
  try { kept = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* nothing yet */ }
  if (Array.isArray(kept)) kept = { all: kept };   // from before there were rooms
  return {
    strokesIn: id => kept[id]?.length ?? 0,
    receive(link, msg) {
      const room = rooms.receive(link, msg);
      if (!room) return;
      const board = room.apps.draw ??= newBoard(room, kept[room.id]);
      draw.receive(room, link, msg);
      if (!['add-stroke', 'clear-canvas'].includes(msg.type)) return;
      kept[room.id] = board.strokes;
      fs.writeFileSync(file, JSON.stringify(kept));
    },
    joined: link => rooms.joined(link),
    /** Somebody was only a guest, so what they've drawn here goes with them. */
    forget(id) {
      if (!kept[id]) return;
      delete kept[id];
      fs.writeFileSync(file, JSON.stringify(kept));
    },
  };
}
