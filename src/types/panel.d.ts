import type { Pair2Peer } from './pair2peer.js';

/**
 * Puts everything on the screen that it takes to connect: the code, the camera, hubs in the network, who waits at the door, and what to do when it doesn't work.
 * Fonts and colours are those of `where`. There's also --p2p-accent and --p2p-on-accent. `link`: offer to send a link. Returns a function that takes it away.
 */
export function mountPanel(p: Pair2Peer, where: HTMLElement, options?: { link?: boolean }): () => void;
