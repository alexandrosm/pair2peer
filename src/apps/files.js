// Sending files and photos to a device, or to several (../files/transfer.js). Nothing comes in before somebody wants it.

import { Files } from '../files/transfer.js';
import { listed } from '../rooms/rooms.js';
import { button, el } from './dom.js';
import { icon } from './icons.js';
import { showPhoto } from './remote.js';

const PICTURE = /^image\/(jpeg|png|webp|gif|avif)$/;
const SMALL_PICTURE = 30e6;      // bytes. Larger ones take a phone too long just for a thumbnail

/** 12 KB, 3.4 MB, 1.2 GB */
export function sizeInWords(bytes) {
  const [n, unit] = bytes < 999.5e3 ? [bytes / 1e3, 'KB'] : bytes < 999.5e6 ? [bytes / 1e6, 'MB'] : [bytes / 1e9, 'GB'];
  return `${unit === 'KB' ? Math.ceil(n) : n < 9.95 ? n.toFixed(1) : Math.round(n)} ${unit}`;
}
const total = items => items.reduce((sum, i) => sum + i.size, 0);
const countInWords = items => (items.length === 1 ? items[0].about.name : items.every(i => i.about.mime.startsWith('image/')) ? `${items.length} photos` : `${items.length} files`);

const filesOf = room => room.apps.files ??= new Files({ links: () => room.links, me: () => room.me, send: (msg, link) => room.send(msg, link) });

function save(url, name) {
  const link = el('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
}

/** The app: see index.js for what it consists of. */
export const files = {
  label: 'Files',
  about: 'Send photos and files of any size',

  receive(room, link, msg) {
    if (!/^file(s|-get|-got|-stop)$/.test(msg.type)) return false;
    const offer = filesOf(room).receive(link, msg);
    if (offer) room.news('files', link, `Has ${countInWords(offer.items)} for you, ${sizeInWords(total(offer.items))}`);
    return true;
  },
  catchUp(room, link) { filesOf(room).joined(link); },

  open(room) {
    const all = filesOf(room), urls = new Map(), rows = new Map();
    const picker = el('input', { type: 'file', multiple: true, hidden: true, onchange() { all.offer(picker.files); picker.value = ''; } });
    const choose = button('Choose files', () => picker.click(), { className: 'wide' });
    const list = el('div', { className: 'batches' }), hint = el('p', { className: 'hint', textContent: `Photos, videos, anything, as large as you like. They go straight to ${room.kind === 'one' ? 'the other device' : 'the others'}, and stay here as well.` });
    const slow = el('p', { className: 'hint', textContent: 'You\'re connected through a relay. That takes longer, and large files use up what it allows in a month.' });
    const node = el('div', { className: 'files' }, choose, picker, hint, slow, list);

    const urlOf = file => { if (!urls.has(file)) urls.set(file, URL.createObjectURL(file)); return urls.get(file); };
    const face = (about, file) => (file && PICTURE.test(about.mime) && file.size < SMALL_PICTURE
      ? el('button', { type: 'button', className: 'thumb', 'aria-label': `Show ${about.name}`, onclick: () => showPhoto(file) }, el('img', { src: urlOf(file), alt: '', loading: 'lazy' }))
      : el('span', { className: 'thumb' }, icon(about.mime.startsWith('image/') ? 'photo' : 'files', 24)));

    // A row for one file. It's only drawn anew when it looks different, so that taps on it count.
    function line(key, looks, make) {
      const old = rows.get(key);
      if (old?.looks === looks) return old.node;
      const made = make();
      rows.set(key, { looks, node: made });
      return made;
    }
    const oneOfOurs = (batch, file, no) => {
      const there = room.links.filter(l => batch.got.get(no)?.has(l.id)).map(l => l.name), about = { name: file.name, mime: file.type };
      return line(`${batch.id} ${no}`, there.join(), () => el('li', {}, face(about, file), el('span', { className: 'file-text' }, el('strong', { textContent: file.name }),
        el('small', { textContent: `${sizeInWords(file.size)}${there.length ? `, ${listed(there)} ${there.length > 1 ? 'have' : 'has'} it` : ''}` }))));
    };
    const oneOfTheirs = item => {
      const { about, state, done, size } = item, percent = size ? Math.floor(100 * done / size) : 100;
      return line(`${item.batch} ${item.no}`, `${state} ${state === 'coming' ? percent : ''}`, () => {
        const words = { offered: '', waiting: done ? `${percent}%, waiting to go on` : 'next', coming: `${percent}%`, here: 'arrived', stopped: done ? `stopped at ${percent}%` : '', gone: 'not there any more' }[state];
        const act = state === 'offered' || state === 'stopped' ? button(done ? 'Go on' : 'Get', () => all.get(item))
          : state === 'here' ? button('Save', () => save(urlOf(item.file), about.name))
            : state === 'gone' ? '' : button('Stop', () => all.stop(item), { className: 'secondary' });
        return el('li', { 'data-state': state }, face(about, item.file), el('span', { className: 'file-text' }, el('strong', { textContent: about.name }),
          el('small', { textContent: [sizeInWords(size), words].filter(Boolean).join(', ') }),
          ...(['coming', 'waiting'].includes(state) ? [el('progress', { max: size || 1, value: done })] : [])), act);
      });
    };

    function draw() {
      const batches = [
        ...[...all.ours.values()].map(b => {
          const done = b.files.every((f, no) => room.links.every(l => b.got.get(no)?.has(l.id)));
          return { id: b.id, title: `From you${room.kind === 'one' ? '' : ' to all here'}`, rows: b.files.map((f, no) => oneOfOurs(b, f, no)), acts: [button('Take back', () => all.forget(b.id), { className: 'secondary' })],
            note: done ? '' : `They can get ${b.files.length > 1 ? 'these' : 'this'} for as long as this page is open.` };
        }),
        ...[...all.theirs.values()].map(b => {
          const wanted = b.items.filter(i => ['offered', 'stopped'].includes(i.state)), here = b.items.filter(i => i.file), several = b.items.length > 1;
          const shared = here.map(i => i.file), canShare = shared.length > 0 && !!navigator.canShare?.({ files: shared });
          return { id: b.id, title: `From the ${room.nameOf(b.from)}`, rows: b.items.map(oneOfTheirs), acts: [
            ...(several && wanted.length > 1 ? [button(`Get all, ${sizeInWords(total(wanted) - wanted.reduce((n, i) => n + i.done, 0))}`, () => all.get(...wanted))] : []),
            ...(several && here.length === b.items.length ? [button('Save all', async () => { for (const i of here) { save(urlOf(i.file), i.about.name); await new Promise(r => setTimeout(r, 400)); } })] : []),
            ...(canShare && here.length === b.items.length ? [button('Share', () => navigator.share({ files: shared }).catch(() => { /* they changed their mind */ }), { className: 'secondary' })] : []),
          ] };
        }),
      ].reverse();
      hint.hidden = batches.length > 0;
      slow.hidden = !room.links.some(l => l.way?.relayed);
      const looks = batches.map(b => `${b.id} ${b.title} ${b.acts.map(a => a.textContent)} ${b.note}`).join('|');
      if (looks !== list.dataset.looks) {
        list.dataset.looks = looks;
        list.replaceChildren(...batches.map(b => el('section', {}, el('div', { className: 'batch-head' }, el('h3', { textContent: b.title }), ...b.acts), el('ul', {}, ...b.rows), ...(b.note ? [el('p', { className: 'fine', textContent: b.note })] : []))));
      } else batches.forEach((b, i) => { const ul = list.children[i].querySelector('ul'); b.rows.forEach((r, k) => { if (ul.children[k] !== r) ul.children[k].replaceWith(r); }); });
    }

    // On a computer they can also be dropped here, or pasted.
    const drag = e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); node.toggleAttribute('data-over', e.type === 'dragover'); } };
    const drop = e => { drag(e); if (e.dataTransfer?.files.length) all.offer(e.dataTransfer.files); };
    const paste = e => { if (e.clipboardData?.files.length) all.offer(e.clipboardData.files); };
    const events = [['dragover', drag], ['dragleave', drag], ['drop', drop], ['paste', paste]];
    for (const [type, fn] of events) addEventListener(type, fn);
    all.addEventListener('change', draw);
    room.addEventListener('change', draw);
    draw();
    return { node, close() {
      for (const [type, fn] of events) removeEventListener(type, fn);
      all.removeEventListener('change', draw);
      room.removeEventListener('change', draw);
      setTimeout(() => { for (const url of urls.values()) URL.revokeObjectURL(url); }, 60000);   // some may still be on their way to the downloads
    } };
  },
};
