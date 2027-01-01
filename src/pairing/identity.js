// This device's lasting identity and the devices it has paired with, kept in IndexedDB.
//
// The identity is the DTLS certificate. Its private key can't be read out, not even by this page;
// the browser only stores and uses it. Keeping it means our fingerprint is the same next time, so
// a device that has met us recognises us. When storage is missing (plain http from anywhere but a
// computer at home, private mode, a browser that can't store certificates) we get a certificate for
// this visit and remember nobody.

import { pageFrom } from '../codec/link.js';
import { makeCertificate } from './session.js';
import { sameBytes } from './bytes.js';
import { hexToBytes, parseSDP } from '../codec/sdp-codec-v3.js';

const STORE = 'identity';
const DAY = 24 * 60 * 60 * 1000;
const LIFETIME = 365 * DAY;        // the most browsers allow
const RENEW_BEFORE = 14 * DAY;     // a new certificate is a new identity: others have to pair again
export const MAX_PEERS = 12;       // each one is a guess to try when someone unknown connects
const MAX_PLACES = 4;              // for each of them: home, work, …

// (A page that a hub hands out is where this device comes back to. Somebody who can change that page on its way could pose as this device there, but could have
// read the code that has led here just as well.)
const mayKeep = () => { try { return (!!globalThis.isSecureContext || !!pageFrom()) && !!globalThis.indexedDB; } catch { return false; } };

function open(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function transact(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    let result;
    fn(tx.objectStore(STORE), value => { result = value; });
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// getFingerprints() is missing in Firefox up to at least 137. Any description made with it says it too.
async function fingerprint(certificate) {
  if (!certificate) return null;
  const listed = certificate.getFingerprints?.().find(f => f.algorithm === 'sha-256');
  if (listed) return hexToBytes(listed.value);
  const pc = new RTCPeerConnection({ certificates: [certificate] });
  try {
    pc.createDataChannel('x');
    return parseSDP((await pc.createOffer()).sdp).fp;
  } finally {
    pc.close();
  }
}

const usable = cert => cert?.expires > Date.now() + RENEW_BEFORE;

export class Identity {
  #db = null;
  certificate = null;
  fp = null;           // its SHA-256 fingerprint
  // [{ fp: Uint8Array, name, lastSeen, places, code, checked }], most recent first. places: see meet.js; code: a
  // hub's, which always works; checked: someone here has made sure that it's the one they mean
  peers = [];

  /** True if this certificate will still be here next time, so others may remember it. */
  get kept() { return this.#db !== null; }

  /** `name`: of the database. Every app has its own (../storage.js). */
  static async load({ keep = true, name = 'pair2peer' } = {}) {
    const id = new Identity();
    if (keep && mayKeep()) {
      try {
        const db = await open(name);
        let [cert, peers] = await transact(db, 'readonly', (s, done) => {
          const c = s.get('certificate');
          const p = s.get('peers');
          p.onsuccess = () => done([c.result, p.result]);
        });
        if (!usable(cert)) {
          const fresh = await makeCertificate({ expires: LIFETIME });
          if (!fresh) throw new Error('no certificate to keep');
          // Another tab may have done the same meanwhile: the first one stored wins.
          await transact(db, 'readwrite', s => {
            const r = s.get('certificate');
            r.onsuccess = () => { if (!usable(r.result)) s.put(fresh, 'certificate'); };
          });
          cert = await transact(db, 'readonly', (s, done) => { const r = s.get('certificate'); r.onsuccess = () => done(r.result); });
        }
        id.certificate = cert;
        id.fp = await fingerprint(cert);
        id.peers = (Array.isArray(peers) ? peers : []).filter(p => p?.fp?.length === 32);
        id.#db = db;
        return id;
      } catch (err) {
        console.warn('Not remembering devices:', err?.name, err?.message);
      }
    }
    id.certificate = await makeCertificate();
    id.fp = await fingerprint(id.certificate);
    return id;
  }

  find(fp) { return this.peers.find(p => sameBytes(p.fp, fp)) ?? null; }

  /** Remember a device we are connected to, and how to reach it again. `away`: with its code, also from other networks. Resolves to true if it is new. */
  async remember(fp, name, place = null, code = null, checked = false, away = false) {
    if (!this.kept || fp?.length !== 32) return false;
    const before = this.find(fp);
    const places = [...(place ? [place] : []), ...(before?.places ?? []).filter(p => p.from !== place?.from)].slice(0, MAX_PLACES);
    this.peers = [{ fp, name, lastSeen: Date.now(), places, code, checked: checked || !!before?.checked, away }, ...this.peers.filter(p => !sameBytes(p.fp, fp))].slice(0, MAX_PEERS);
    await this.#save();
    return !before;
  }

  async forget(fp) {
    this.peers = this.peers.filter(p => !sameBytes(p.fp, fp));
    await this.#save();
  }

  /** Forget everyone and drop the identity itself. Load a new one afterwards. */
  async reset() {
    this.peers = [];
    if (this.#db) await transact(this.#db, 'readwrite', s => s.clear());
  }

  async #save() {
    if (this.#db) await transact(this.#db, 'readwrite', s => s.put(this.peers, 'peers')).catch(err => console.warn('Could not save devices:', err));
  }
}

/**
 * Whether to use ICE credentials derived from the fingerprint (see session.js). It means rewriting
 * what the browser generated, which is tested only in Chromium. iPhone browsers, Chrome included,
 * are WebKit and say "CriOS" and the like.
 */
export const canDerive = (nav = navigator) => /Chrom(e|ium)\/\d/.test(nav.userAgent || '');

/** What to call this device on the other one. Browsers don't reveal the owner's name for it. */
export function deviceName(nav = navigator) {
  const ua = nav.userAgent || '';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  return /Linux/.test(ua) ? 'Linux computer' : 'Device';
}

/** The name of an Android phone by its model, if that is one people know: "Pixel 9", but not "SM-S921B". */
export function nameOfModel(model) {
  if (/^SM-/.test(model ?? '')) return /^SM-[TXP]/.test(model) ? 'Samsung tablet' : 'Samsung phone';
  return /^(Pixel|moto|motorola|OnePlus|Nokia|Xperia|Redmi|POCO|Galaxy|HUAWEI|HONOR|Nothing|Fairphone)\b/i.test(model ?? '') ? model : null;
}
