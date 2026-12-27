// The apps that a room can open (../rooms/rooms.js), in the order in which they are shown. Each is an object with
//
//   label, about               what it's called, and what it's for in a few words, which may depend on the room
//   open(room, tools)          returns { node, close(), go(at) }: what to show, what to do when it's closed, and if it has
//                              screens of its own, a way to open one
//   receive(room, link, msg)   optional: takes a message from a device in it, also while it isn't open. Returns whether
//                              it was for this app
//   catchUp(room, link)        optional: `link` has joined the room. If there is nothing here yet, ask what there is
//
// What it remembers of a room is in room.apps, and room.news() counts what nobody has seen yet.

import { draw } from './canvas.js';
import { chat } from './chat.js';
import { distance } from './distance.js';
import { files } from './files.js';
import { games } from './games.js';
import { parts } from './peripherals.js';

export const APPS = Object.freeze({ parts, chat, files, draw, games, distance });

/** The apps to believe a device has, from the list it sent. Before 4.0 there was no list, and these. */
export const cleanApps = list => (Array.isArray(list) ? Object.keys(APPS).filter(name => list.includes(name)) : ['parts', 'chat', 'draw']);
