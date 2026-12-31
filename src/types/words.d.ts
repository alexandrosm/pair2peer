import type { Device, Door, News, Pair2Peer, Trouble } from './pair2peer.js';

/** `turn`: whoever holds this device has to do something now. */
export type Tone = 'info' | 'turn' | 'warn' | 'error';

/** `app`: what to call your app. `settings`: can people switch off the internet in it, and enter a relay? */
export function wordsFor(options?: { app?: string; settings?: boolean }): {
  /** How it stands. `camera`: can somebody scan with this device? `facing`: do both cameras see the other screen? */
  state(p: Pair2Peer, options?: { camera?: boolean; facing?: boolean }): { text: string; tone: Tone };
  /** What has just happened. `ms`: for how long it's worth showing. */
  news(news: News): { text: string; tone: Tone; ms?: number };
  /** `allow`: what a button says that asks for a permission, see Trouble.allow(). */
  trouble(trouble: Trouble): { title: string; text: string; steps: string[]; allow: string | null };
  /** `no`: what a button says that turns it away. Null if it's this device that waits. */
  door(door: Door): { title: string; text: string; no: string | null };
  /** After a wrong number. */
  wrong(door: Door): string;
  /** Why there's only a relay in between. Null: nobody knows yet, or there's none. */
  way(device: Device): { text: string; steps: string[] } | null;
};
