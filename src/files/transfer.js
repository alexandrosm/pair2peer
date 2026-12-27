// Files straight from one device to others, of any size. Whoever has some says so, and each of the others gets what it
// wants, when it wants it. The bytes go over a data channel of their own, so that everything else goes on meanwhile.
//
//   files      { id, list: [{ name, size, mime }] }   we have these for you
//   file-get   { id, no, from, channel }              send us that one, from this byte on, over the channel with this number
//   file-got   { id, no }                             we have all of it
//   file-stop  { id, no, why }                        never mind, or it isn't there any more; both ways
//
// If the connection is lost in between, it goes on where it was once it's back.

const PIECE = 64 * 1024;         // of a message. Every browser takes that much
const READ = 2 * 2 ** 20;        // of a file at once
const HIGH = 4 * 2 ** 20, LOW = 2 ** 20;   // how much may wait to go out
const GATHER = 8 * 2 ** 20;      // then the browser may put what has arrived on the disk
const CHANNELS = { from: 300, to: 900 };
const MOST_FILES = 200, MOST_NAME = 120;
const OPEN_MS = 15000;
const LOOK_MS = 500;
// What a browser shows by itself without running anything in it.
const HARMLESS = /^(image\/(jpeg|png|webp|gif|avif|heic|heif)|video\/[\w.+-]+|audio\/[\w.+-]+|application\/pdf|text\/plain)$/;

const isId = id => typeof id === 'string' && /^[\w-]{8,40}$/.test(id);
export const cleanFileName = name => String(name ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069/\\:*?"<>|]/g, '_').replace(/^\.+/, '_').slice(-MOST_NAME).trim() || 'file';

/** One file on its way to us, or from us to one device. */
class Item extends EventTarget {
  /** 'offered', 'waiting', 'coming', 'here', 'stopped' or 'gone': its device doesn't have it any more. */
  state = 'offered';
  done = 0;                      // bytes
  /** Once it's here: a File. */
  file = null;
  since = 0;
  parts = [];
  small = [];
  smallSize = 0;

  constructor(fields) { super(); Object.assign(this, fields); }
  get size() { return this.about.size; }
}

/**
 * All files of a room. Events: change: something has moved.
 * `links()`: the devices in it. `send(msg, link)`: to one of them, or to all. `me`: our id.
 */
export class Files extends EventTarget {
  /** What we have for others: { id, files, got: Map no -> Set of link ids }. */
  ours = new Map();
  /** What others have for us: { id, link id, items }. */
  theirs = new Map();
  #links;
  #send;
  #me;
  #next = 0;
  #busy = new Set();             // ids of the devices that are sending us something
  #sending = new Map();          // `${link id} ${batch} ${no}` -> channel
  #told = 0;

  constructor({ links, send, me }) {
    super();
    this.#links = links;
    this.#send = send;
    this.#me = me;
  }

  #change(now = true) {
    // Dozens of times a second while something comes in, and nobody can see that.
    if (!now && performance.now() - this.#told < 100) return;
    this.#told = performance.now();
    this.dispatchEvent(new CustomEvent('change'));
  }

  // ---------- from us ----------

  /** Offer these, a list of File. */
  offer(files) {
    const list = [...files].slice(0, MOST_FILES);
    if (!list.length) return null;
    const batch = { id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`, files: list, got: new Map() };
    this.ours.set(batch.id, batch);
    this.#send(this.#about(batch));
    this.#change();
    return batch;
  }

  #about({ id, files }) { return { type: 'files', id, list: files.map(f => ({ name: cleanFileName(f.name), size: f.size, mime: f.type })) }; }

  /** Take an offer back. */
  forget(id) {
    const batch = this.ours.get(id);
    if (!batch) return;
    this.ours.delete(id);
    batch.files.forEach((_, no) => this.#send({ type: 'file-stop', id, no, why: 'gone' }));
    for (const [key, channel] of this.#sending) if (key.includes(` ${id} `)) channel.close();
    this.#change();
  }

  async #onGet(link, { id, no, from, channel: number }) {
    const file = this.ours.get(id)?.files[no], key = `${link.id} ${id} ${no}`;
    if (!file) return this.#send({ type: 'file-stop', id, no, why: 'gone' }, link);
    if (!Number.isInteger(number) || number < CHANNELS.from || number > CHANNELS.to + 1 || !Number.isInteger(from) || from < 0 || from > file.size || !link.pc) return;
    this.#sending.get(key)?.close();
    const channel = link.pc.createDataChannel('file', { negotiated: true, id: number });
    channel.binaryType = 'arraybuffer';
    this.#sending.set(key, channel);
    const over = closed(channel);
    try {
      if (!await opened(channel)) throw new Error('the channel did not open');
      channel.bufferedAmountLowThreshold = LOW;
      for (let at = from; at < file.size && channel.readyState === 'open'; at += READ) {
        const bytes = await file.slice(at, at + READ).arrayBuffer();
        for (let i = 0; i < bytes.byteLength && channel.readyState === 'open'; i += PIECE) {
          if (channel.bufferedAmount > HIGH) await Promise.race([over, new Promise(r => channel.addEventListener('bufferedamountlow', r, { once: true }))]);
          if (channel.readyState === 'open') channel.send(new Uint8Array(bytes, i, Math.min(PIECE, bytes.byteLength - i)));
        }
      }
    } catch (err) {
      console.warn('Sending a file failed:', err?.name, err?.message);
      // It was moved or changed since somebody picked it.
      if (err?.name === 'NotReadableError' || err?.name === 'NotFoundError') this.#send({ type: 'file-stop', id, no, why: 'gone' }, link);
      channel.close();
    }
    await over;                  // whoever gets it closes the channel, once everything has arrived
    if (this.#sending.get(key) === channel) this.#sending.delete(key);
  }

  // ---------- to us ----------

  #onOffer(link, { id, list }) {
    if (!isId(id) || this.theirs.has(id) || !Array.isArray(list) || !list.length || list.length > MOST_FILES) return false;
    const items = list.map((f, no) => new Item({ batch: id, no, from: link.id, about: { name: cleanFileName(f?.name), size: Number.isInteger(f?.size) && f.size >= 0 ? f.size : 0, mime: String(f?.mime ?? '').slice(0, 100) } }));
    this.theirs.set(id, { id, from: link.id, items });
    this.#change();
    return true;
  }

  /** We want these: they come one after the other from each device. */
  get(...items) {
    for (const item of items) if (['offered', 'stopped'].includes(item.state)) item.state = 'waiting';
    this.#change();
    this.#fetchNext();
  }
  stop(item) {
    if (!['waiting', 'coming'].includes(item.state)) return;
    item.state = 'stopped';
    item.channel?.close();
    this.#change();
  }

  #fetchNext() {
    for (const { from, items } of this.theirs.values()) {
      const link = this.#links().find(l => l.id === from), item = items.find(i => i.state === 'waiting');
      if (link && item && !this.#busy.has(from)) this.#fetch(link, item).catch(err => console.warn('Getting a file failed:', err));
    }
  }

  async #fetch(link, item) {
    const { batch: id, no } = item;
    if (!item.size) {
      this.#finish(link, item);
      return this.#fetchNext();
    }
    this.#busy.add(link.id);
    item.state = 'coming';
    item.since = performance.now();
    const before = item.done;
    // Odd ones for one of the two, even ones for the other, so that both can use the next one at any time.
    const span = (CHANNELS.to - CHANNELS.from) / 2, number = CHANNELS.from + 2 * (this.#next++ % span) + (this.#me() < link.id ? 0 : 1);
    try {
      const channel = item.channel = link.pc.createDataChannel('file', { negotiated: true, id: number });
      channel.binaryType = 'arraybuffer';
      const all = new Promise(resolve => {
        channel.addEventListener('message', ({ data }) => {
          if (!(data instanceof ArrayBuffer) || item.state !== 'coming') return;
          item.small.push(data);
          item.smallSize += data.byteLength;
          item.done += data.byteLength;
          if (item.smallSize >= GATHER) this.#gather(item);
          if (item.done >= item.size) resolve();
          this.#change(false);
        });
      });
      this.#send({ type: 'file-get', id, no, from: item.done, channel: number }, link);
      if (await opened(channel)) await Promise.race([all, closed(channel)]);
      channel.close();
      if (item.done === item.size) {
        const seconds = (performance.now() - item.since) / 1000;
        console.log(`Got a file of ${(item.size / 1e6).toFixed(1)} MB in ${seconds.toFixed(1)} s: ${((item.size - before) * 8 / 1e6 / seconds).toFixed(0)} Mbit/s`);
        this.#finish(link, item);
      } else if (item.done > item.size) Object.assign(item, { state: 'gone', parts: [], small: [], smallSize: 0, done: 0 });
      else if (item.state === 'coming') item.state = 'waiting';     // the connection was lost, or theirs was
    } finally {
      item.channel = null;
      this.#busy.delete(link.id);
      this.#change();
    }
    if (item.state === 'waiting') await new Promise(r => setTimeout(r, 1000));
    this.#fetchNext();
  }

  #finish(link, item) {
    this.#gather(item);
    const { name, mime } = item.about;
    item.file = new File(item.parts, name, { type: HARMLESS.test(mime) ? mime : 'application/octet-stream' });
    item.parts = [];
    item.state = 'here';
    this.#send({ type: 'file-got', id: item.batch, no: item.no }, link);
    this.#change();
  }

  #gather(item) {
    if (item.small.length) item.parts.push(new Blob(item.small));
    item.small = [];
    item.smallSize = 0;
  }

  // ---------- both ----------

  /** This device is here, for the first time or again. */
  joined(link) {
    for (const batch of this.ours.values()) this.#send(this.#about(batch), link);
    this.#fetchNext();
  }

  /** A message from `link`. Returns the offer in it if it's a new one, else null. */
  receive(link, msg) {
    const { type, id, no } = msg;
    if (type === 'files') return this.#onOffer(link, msg) ? this.theirs.get(id) : null;
    if (type === 'file-get') this.#onGet(link, msg).catch(err => console.warn('Sending a file failed:', err));
    else if (type === 'file-got') {
      const batch = this.ours.get(id);
      if (!batch?.files[no]) return null;
      batch.got.set(no, (batch.got.get(no) ?? new Set()).add(link.id));
      this.#change();
    } else if (type === 'file-stop') {
      const batch = this.theirs.get(id), item = batch?.from === link.id ? batch.items[no] : null;
      if (item && item.state !== 'here') {
        item.state = 'gone';
        item.channel?.close();
        this.#change();
      }
    }
    return null;
  }
}

// When a connection is closed on this side, its channels are too, but browsers don't say so. So look now and then.
const closed = channel => new Promise(resolve => {
  const done = () => { clearInterval(timer); resolve(); };
  const timer = setInterval(() => { if (channel.readyState === 'closed') done(); }, LOOK_MS);
  channel.addEventListener('close', done);
});

const opened = channel => new Promise(resolve => {
  if (channel.readyState === 'open') return resolve(true);
  const timer = setTimeout(resolve, OPEN_MS, false);
  channel.addEventListener('open', () => { clearTimeout(timer); resolve(true); });
  channel.addEventListener('close', () => { clearTimeout(timer); resolve(false); });
});
