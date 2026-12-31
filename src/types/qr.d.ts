import type { Code } from './pair2peer.js';

/** Draw a code in a canvas, with the white around it that it needs. */
export function drawCode(canvas: HTMLCanvasElement, code: Code | string | Uint8Array): { version: number; modules: number };

/** A camera that reads codes. */
export class Scanner {
  /** `onCode`: what it has read, for Pair2Peer.scan(). `facing`: 'environment' is the camera on the back, 'user' the one on the side of the screen. */
  constructor(video: HTMLVideoElement, options: { onCode: (bytes: Uint8Array) => void; facing?: 'environment' | 'user' });
  readonly running: boolean;
  /** Is it the camera on the side of the screen? */
  readonly front: boolean;
  readonly facing: 'environment' | 'user';
  /** Once somebody has tapped. Rejects as getUserMedia() does. */
  start(facing?: 'environment' | 'user'): Promise<void>;
  stop(): void;
  switchCamera(): Promise<'environment' | 'user'>;
}
