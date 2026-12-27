// Whom you have something open with: one device, all of them, or some you picked. Each of these rooms has its own chat,
// its own drawing and so on, so what you write to one device isn't for the others.
//
// Everyone in a room is linked to everyone else (../group/group.js), so there is nobody in the middle and nobody in
// charge: whoever has something for a room sends it to all in it. A message says which room it's for:
//
//   no `room`       just the two of us. That's also all that versions before 4.0 know
//   room: 'all'     everyone who is connected
//   room: <id>      some of us. A message { type: 'room', id, members } goes ahead of the first one

const ALL = 'all';
const MOST_ROOMS = 50;           // that others can put us in
const isRoomId = id => typeof id === 'string' && /^[\w-]{8,40}$/.test(id);

/** "A", "A and B", "A, B and C" */
export const listed = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Events: news: something has arrived for an app that isn't open here. change: who is in it, or what they are called. */
export class Room extends EventTarget {
  /** What each app remembers of this room, under its name. */
  apps = {};
  /** How much has arrived that nobody here has seen, likewise. And the last of it, in words. */
  unread = {};
  latest = '';
  /** The name of the app that is open here and on screen, if any. */
  showing = null;
  #links;
  #send;
  #me;
  #names;
  #members;
  /** Options for sound and picture with one of these devices, see ../parts/media.js. */
  media;

  /**
   * `kind`: 'one', 'all' or 'some'. `links()`: the devices in it that are connected. `members()`: the ids of all others in
   * it, unless it's for everyone. `names`: of all we have met.
   */
  constructor({ id, kind, links, send, me, names, members, media }) {
    super();
    this.id = id;
    this.kind = kind;
    this.#members = members;
    this.#links = links;
    this.#send = send;
    this.#me = me;
    this.#names = names;
    this.media = media;
  }

  get links() { return this.#links(); }
  /** Our own id, as the others have it. */
  get me() { return this.#me(); }
  nameOf(id) { return id === this.me ? 'You' : this.links.find(l => l.id === id)?.name ?? this.#names.get(id) ?? 'Someone'; }
  /** Who else is in it, as a title. It stays the same while one of them is gone. */
  get title() { return this.kind === 'all' ? 'Everyone' : listed(this.#members().map(id => this.nameOf(id))); }
  /** Those it's meant for that aren't connected now, by name. */
  get missing() { return this.kind === 'all' ? [] : this.#members().filter(id => !this.links.some(l => l.id === id)).map(id => this.nameOf(id)); }
  /** Send `msg` to all in it, or to one of them. Returns whether it went to anyone. */
  send(msg, link = null) {
    return this.#send(this.kind === 'one' ? msg : { ...msg, room: this.id }, link ? [link] : this.links) > 0;
  }

  /** Something new for `app`, from `link`. `text`: what, to show it where the app isn't open. `at`: where in the app. */
  news(app, link, text = '', at = null) {
    if (this.showing === app) return;
    this.unread[app] = (this.unread[app] ?? 0) + 1;
    if (text) this.latest = this.kind === 'one' ? text : `${link.name}: ${text}`;
    this.dispatchEvent(new CustomEvent('news', { detail: { app, link, text, at } }));
  }
  seen(app) {
    if (!this.unread[app]) return;
    this.unread[app] = 0;
    if (!this.anyUnread) this.latest = '';
    this.dispatchEvent(new CustomEvent('news', { detail: { app } }));
  }
  get anyUnread() { return Object.values(this.unread).reduce((n, count) => n + count, 0); }
}

/**
 * Events: change: there are other rooms, or other people in them. news { room, app, link, text }: something has arrived
 * there that nobody has seen; without `link`: somebody has now. join { room, link }: that device is in there now, or has told us of it, and may know more than we do.
 * left, moved { room, link }: what tell() was told.
 */
export class Rooms extends EventTarget {
  #links;
  #send;
  #me;
  #rooms = new Map();            // id -> Room. A device's id is its link's
  #members = new Map();          // id of a room of some -> ids of the links in it
  #names = new Map();            // id -> what it was called last
  #announced = new Set();        // those of some that the others know. They hear of it once there is something to say
  #media;

  /**
   * `links()`: who is connected. `send(msg, links)`: returns to how many it went. `me()`: our own id, as others have it.
   * `media(link)`: options for sound and picture with that device.
   */
  constructor({ links, send, me, media = () => ({}) }) {
    super();
    this.#media = media;
    this.#links = links;
    this.#send = send;
    this.#me = me;
  }

  #add(id, kind, links) {
    const room = new Room({ id, kind, links, me: this.#me, names: this.#names, media: this.#media, members: () => [...this.#members.get(id) ?? [id]], send: (msg, to) => {
      if (kind === 'some' && !this.#announced.has(id)) this.#announce(room);
      return this.#send(msg, to);
    } });
    room.addEventListener('news', e => this.dispatchEvent(new CustomEvent('news', { detail: { room, ...e.detail } })));
    this.#rooms.set(id, room);
    return room;
  }

  /** The room with just this device. Its id is the device's. It stays the same if they go and come back. */
  with({ id }) { return this.#rooms.get(id) ?? this.#add(id, 'one', () => this.#links().filter(l => l.id === id)); }
  get all() { return this.#rooms.get(ALL) ?? this.#add(ALL, 'all', this.#links); }

  /** A room with some of them, the same one if there is one already. */
  some(links) {
    const ids = links.map(l => l.id).sort(), all = this.#links().map(l => l.id).sort();
    if (ids.length === 1) return this.with(links[0]);
    if (ids.join() === all.join()) return this.all;
    for (const [id, members] of this.#members) if ([...members].sort().join() === ids.join()) return this.#rooms.get(id);
    return this.#some(crypto.randomUUID(), ids);
  }

  #some(id, members) {
    this.#members.set(id, new Set(members));
    return this.#add(id, 'some', () => this.#links().filter(l => this.#members.get(id).has(l.id)));
  }

  #announce(room, links = room.links) {
    this.#send({ type: 'room', id: room.id, members: [this.#me(), ...this.#members.get(room.id)] }, links);
    if (this.#announced.has(room.id)) return;
    this.#announced.add(room.id);
    this.changed();
  }

  /** The rooms there are now: one for each device, one for all if there are several, and those of some that are in use. */
  get list() {
    const links = this.#links();
    return [
      ...links.map(l => this.with(l)),
      ...(links.length > 1 ? [this.all] : []),
      ...[...this.#announced].map(id => this.#rooms.get(id)).filter(r => r.links.length > 1),
    ];
  }

  /**
   * A message has come in from `link`. Returns the room it's for; or null if it only told us of one, or is for none that
   * the two of us are in.
   */
  receive(link, msg) {
    if (msg.type === 'room') {
      const { id, members } = msg, me = this.#me();
      if (!isRoomId(id) || !Array.isArray(members) || members.length > 64 || !members.every(m => typeof m === 'string') || !members.includes(link.id) || !members.includes(me)) return null;
      if (this.#rooms.has(id) || this.#members.size >= MOST_ROOMS) return null;   // who is in a room doesn't change
      const room = this.#some(id, members.filter(m => m !== me));
      this.#announced.add(id);
      this.changed();
      this.dispatchEvent(new CustomEvent('join', { detail: { room, link } }));
      return null;
    }
    if (msg.room === undefined) return this.with(link);
    if (msg.room === ALL) return this.all;
    return this.#members.get(msg.room)?.has(link.id) ? this.#rooms.get(msg.room) : null;
  }

  /** `link` is here, for the first time or again. It may have forgotten the rooms we share. */
  joined(link) {
    this.with(link);
    this.all;                    // even if they are the first: a hub knows what was there before
    for (const id of this.#announced) if (this.#members.get(id).has(link.id)) this.#announce(this.#rooms.get(id), [link]);
    this.changed();
    for (const room of this.#rooms.values()) if (room.links.includes(link)) this.dispatchEvent(new CustomEvent('join', { detail: { room, link } }));
  }

  /** Tell its rooms about this device: it has 'left', or its connection has 'moved' to a better one. */
  tell(type, link) {
    for (const [id, room] of this.#rooms) if (room.kind === 'all' || id === link.id || this.#members.get(id)?.has(link.id)) this.dispatchEvent(new CustomEvent(type, { detail: { room, link } }));
  }

  /** Others are connected, or what we know of them has changed. */
  changed() {
    for (const { id, name } of this.#links()) this.#names.set(id, name);
    for (const room of this.#rooms.values()) room.dispatchEvent(new CustomEvent('change'));
    this.dispatchEvent(new CustomEvent('change'));
  }
}
