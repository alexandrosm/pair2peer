// What pair2peer.js offers. docs/package.md says how to use it.

/** Who gets in, by how they've come: 'member'; 'guest', only for now; 'ask', somebody has to make sure first; or 'no'. */
export type Answer = 'member' | 'guest' | 'ask' | 'no';
export interface Policy {
  /** Somebody who has our code. */
  code: Answer;
  /** Somebody who has only found this device. */
  found: Answer;
  /** Somebody whom a member brings along. Otherwise 'member'. */
  via?: Answer;
  /** Guests are here for this device, not for each other. */
  apart?: boolean;
  /** Having been here before isn't enough, unless somebody has made sure back then. */
  checks?: boolean;
}
/** What is known about somebody who wants to get in. */
export interface Facts {
  /** It has been in before. */
  known: boolean;
  /** And somebody has made sure that it's the one they mean. */
  checked: boolean;
  /** It has our code. */
  code: boolean;
  /** We have its code. */
  read: boolean;
  /** A member brings it along. */
  via: boolean;
  /** What it calls itself. Anybody can say anything here. */
  name: string;
  device: Device;
}
export type PolicyName = 'home' | 'party' | 'exhibit' | 'careful' | 'closed';
/** Yes is a member. No answer within two minutes is a no. */
export type Decide = (facts: Facts) => Answer | boolean | Promise<Answer | boolean>;
export const POLICIES: Readonly<Record<PolicyName, Readonly<Policy & { about: string }>>>;

export interface Relay { urls: string[]; username: string; credential: string }

export interface Options {
  /** What your app is called. Devices connect only to others where it says the same, or to a hub. */
  app?: string;
  /** Of your app. Others get to know it. */
  version?: string;
  /** What others call this device. Otherwise that's what the browser says it is, such as "Pixel 9". */
  name?: string;
  /** Who gets in. Otherwise 'home'. */
  policy?: PolicyName | Policy | Decide;
  /** False: nothing but the devices takes part. They have to be on the same network then. */
  internet?: boolean;
  /** A TURN server of yours, for when there's no direct way. */
  relay?: Relay | null;
  /** Use a line that goes through a relay without asking anyone. */
  indirect?: boolean;
  /** False: be somebody else every time, and remember nobody. */
  remember?: boolean;
  /** How many devices there may be, with this one: 2 to 8. */
  max?: number;
  /** The address of your app, for the link in a code. Otherwise it's this page. */
  base?: string | null;
  /** False: leave it alone if there's a code in this page's address. */
  opened?: boolean;
  /** How wide you draw the code, in CSS pixels. More goes in if it's large. */
  width?: number | (() => number);
  /** What else others should know about this device: fields of an object. They get it as `device.about`. */
  about?: object | (() => object);
  /** Called before there's a new code, which waits for the promise that this returns. */
  prepare?: (o: { link: Uint8Array | null }) => unknown;
  /** Do both cameras see the other screen, probably? */
  faceToFace?: () => boolean;
}

export interface Code {
  /** An offer can be read by any camera, as it's a link to your app. An answer is only for your app's own. */
  kind: 'offer' | 'answer';
  /** What goes into the picture: the link, or for an answer the bytes, or what gets a phone into the Wi-Fi of a hub. */
  qr: string | Uint8Array;
  link: string | null;
  /** The name of the hub's own Wi-Fi, if that's what the picture is for. A phone that joins it gets your app there. */
  wifi: string | null;
  /** To copy and paste. */
  text: string;
  bytes: Uint8Array;
}

/**
 * How it stands with the next device. `starting`: there's a code in a moment. `ready`: scan it. `scanned`: somebody has, and now it's this device's turn. `answered`: this one
 * has scanned another one. If that takes long, it has to be scanned as well. `hub`: likewise, but a hub only has to be in reach. `connecting`. `waiting`: a link has opened
 * this page, and whoever sent it isn't there yet. `alone`: likewise, and this device isn't online. `no-network`: the browser sees none. `full`: there's no room for one
 * more. `off`: it hasn't started, or is paused. `unable`: this browser has no WebRTC, so it can't connect to anything.
 */
export type State = 'starting' | 'ready' | 'scanned' | 'answered' | 'hub' | 'connecting' | 'waiting' | 'alone' | 'no-network' | 'full' | 'off' | 'unable';
export type ScanResult = 'answered' | 'connecting' | 'duplicate' | 'connected' | 'own-code' | 'stale' | 'invalid' | 'unsupported' | 'restarted' | 'ignored' | 'error' | 'closed';

export interface Hub { id: string; name: string; found: 'ask' | 'guest' }

/** Somebody at a door: a device that wants to get in here, this one where it wants to get in, or somebody at a hub that we're in. */
export interface Door {
  readonly key: string;
  /** What the other one is called. */
  readonly name: string;
  readonly device: Device | null;
  readonly hub: Device | null;
  /** Is it up to somebody here? Then ask for the number that it shows. */
  readonly asks: boolean;
  /** Do we wait ourselves? Then show `number`. */
  readonly waits: boolean;
  readonly number: string | null;
  /** How many a hub has asked about us. Null: it's whoever holds the other device. */
  readonly asked: number | null;
  /** How many wrong numbers are left. */
  readonly tries: number;
  readonly over: boolean;
  readonly outcome: 'member' | 'guest' | false | null;
  readonly why: 'no' | 'number' | 'closed' | null;
  /** Was it the right one? Null: a hub will say so. */
  enter(number: string): boolean | null;
  refuse(): void;
}

/** Why it didn't connect. words.js has the words for it. */
export interface Trouble {
  readonly kind: 'blocked' | 'networks' | 'mobile' | 'android' | 'camera' | 'hidden' | 'theirs' | 'apart' | 'outside' | 'unknown';
  /** Nobody has tried in vain yet, but it's plain that it won't work. */
  readonly early?: boolean;
  /** Somebody has read that. Start again. */
  again(): void;
  /** Ask for the permission that it takes, right when somebody taps. Resolves to whether we have it. */
  allow(): Promise<boolean>;
}

/** Something that whoever holds this device should hear about. words.js has the words for it. */
export interface News {
  kind: 'here' | 'gone' | 'old' | 'slow' | 'retry' | 'failed' | 'invalid' | 'unsupported' | 'stale' | 'error' | 'unused' | 'refused' | 'other-app' | 'owner';
  [more: string]: any;
}

/** A device can't be used any more. */
export interface Left {
  device: Device;
  /** In words, for a log. */
  reason: string;
  /** Somebody there has said goodbye. */
  bye: boolean;
  /** Somebody here has. */
  ours: boolean;
  /** It's likely to come back by itself. */
  back: boolean;
  /** There's a line to it, but only through a relay. */
  still: boolean;
  /** It has just connected anew. There's another Device for it in a moment. */
  again: boolean;
}

/** Somebody who has been in at a hub. */
export interface Person {
  /** The same as `Device.id`. */
  readonly id: string;
  readonly name: string;
  readonly since: Date | null;
  /** When it has come the last time. */
  readonly seen: Date | null;
  /** Who has let it in, by typing in its number. Null: it had the code. */
  readonly by: string | null;
  /** Is it an owner? */
  readonly own: boolean;
  /** Is it there now? */
  readonly here: boolean;
  /** Is it there as a guest? Those that have left aren't in the list any more. */
  readonly guest: boolean;
  /** Has it been thrown out? Then it doesn't get in any more, whatever code it has. */
  readonly out: boolean;
  /** Is it this device? */
  readonly us: boolean;
}

/** What an owner can do with a hub. The first one that gets in owns it, and can make others owners, too. There's a new one of these whenever something has changed. */
export interface Manage {
  /** Who gets in, as the name of a policy. Null: it's one of somebody's own. */
  readonly policy: string | null;
  /** That in words. */
  readonly about: string;
  /** All that the hub has. */
  readonly policies: readonly { readonly name: string; readonly about: string }[];
  /** Those that have been there last. */
  readonly people: readonly Person[];
  setPolicy(name: string): void;
  /** Phones that look for a hub see its name. Its code stays the same. */
  rename(name: string): void;
  /** It's gone at once, and doesn't get in again. */
  throwOut(id: string): void;
  /** It gets in again, like anybody else. */
  takeBack(id: string): void;
  /** Make it an owner as well, or not any more. */
  share(id: string, yes?: boolean): void;
}

export interface DeviceEvents { message: any; change: null; left: Left }

export class Device extends EventTarget {
  private constructor();
  /** The same every time, for a device that keeps who it is. */
  readonly id: string;
  readonly name: string;
  /** Of the app there. */
  readonly version: string;
  /** What it says about itself, see Options.about. Check it. */
  readonly about: Record<string, any>;
  /** Is it a hub, that is a computer that is always there? */
  readonly hub: boolean;
  /** If it's a hub that we own. Otherwise null. */
  readonly manage: Manage | null;
  /** Are we only a guest there? */
  readonly guest: boolean;
  /** What the policy here has made of it. Null: that's still open. */
  readonly as: 'member' | 'guest' | null;
  /** The member that has brought it along, or null. */
  readonly via: Device | null;
  /** Six letters and digits that both screens can show: if they are the same, nobody is in between. */
  readonly check?: string;
  /** Can it be used? */
  readonly open: boolean;
  /** Does it go straight from here to there? If not, it's through a relay. Null: we can't tell yet. */
  readonly direct: boolean | null;
  /** If it waits at a door, here or there. */
  readonly door: Door | null;
  /** If there's only a relay in between: does somebody want to use it all the same, here and there? It takes both. */
  readonly agreed: { here: boolean; there: boolean };
  /** For sound and pictures, see also Pair2Peer.serversFor. */
  readonly pc: RTCPeerConnection;
  /** Anything that JSON can say, or bytes, up to 256 KB. It arrives as it is, and in order. False if it can't be used now. */
  send(data: any): boolean;
  /** Say goodbye. It doesn't come back by itself until reconnect(). */
  disconnect(): void;
  /** Use it although there's only a relay in between, or not any more. */
  useRelay(yes?: boolean): void;
  /** Look for a direct way now, instead of in a while. */
  lookAgain(): void;
  on<K extends keyof DeviceEvents>(type: K, fn: (detail: DeviceEvents[K]) => void): () => void;
  once<K extends keyof DeviceEvents>(type: K): Promise<DeviceEvents[K]>;
}

export interface Events {
  /** Anything may be different now: draw it again. */
  change: null;
  /** There will be a new code in a moment. `link`: what somebody has opened this page with, if it's about that. */
  preparing: { link: Uint8Array | null };
  /** There's no code for now: no room for one more, or it's paused. */
  resting: null;
  code: Code;
  /** Somebody has scanned the code here, and that wasn't enough: now theirs has to be scanned here. */
  scanned: null;
  news: News;
  /** Null: that's over. */
  trouble: Trouble | null;
  /** Somebody waits at a door, or something about that has changed. */
  door: Door;
  /** It can be used from now on. */
  device: Device;
  /** And now it can't any more. */
  left: Left;
  message: { device: Device; data: any };
  /** There's a line to it now, whether it can be used or not. */
  connected: Device;
  /** It has said what it is. */
  hello: Device;
  /** There's no line to it any more. */
  gone: Omit<Left, 'still'>;
  /** Which way it goes, or what's in the way of a direct one. */
  way: Device;
  /** It went through a relay, and goes directly now. */
  direct: Device;
  /** From now on they know each other. `first`: and connect by themselves in this network. */
  remembered: { device: Device; first: boolean };
  /** Another tab is dealing with the link that has opened this one. This one is paused. */
  elsewhere: null;
  /** Somebody has opened a link here, while the page was open already. */
  opened: { link: Uint8Array };
}

export class Pair2Peer extends EventTarget {
  constructor(options?: Options);

  /** The code to show, or null. */
  readonly code: Code | null;
  readonly state: State;
  /** Those that can be used. */
  readonly devices: Device[];
  /** Those that can't be used yet: they wait at a door, here or there, or there's only a relay in between. */
  readonly pending: Device[];
  /** Both. */
  readonly links: Device[];
  readonly connected: boolean;
  readonly doors: Door[];
  /** Hubs in this network that this device could join. */
  readonly nearby: Hub[];
  /** The devices that this one remembers, the last one first. */
  readonly known: { id: string; name: string; lastSeen: number }[];
  /** Those of them that connect by themselves as soon as they are here, too. */
  readonly expected: { id: string; name: string; hub: boolean }[];
  /** The names of those that somebody here has said goodbye to. */
  readonly parted: string[];
  readonly trouble: Trouble | null;
  /** Is one scan or one link enough, wherever they are? */
  readonly anywhere: boolean;
  /** Can somebody who is elsewhere reach this device? */
  readonly online: boolean;
  /** Has somebody opened this page with a code that hasn't been used yet? */
  readonly opened: boolean;
  /** Has a link that somebody has sent opened this page? */
  readonly visiting: boolean;
  /** Would it interrupt anything if this page was loaded again now? */
  readonly busy: boolean;
  readonly max: number;
  /** Is this a browser that can only be connected to one other device at a time? */
  readonly single: boolean;
  /** What others know this device by. Null until it's been looked up. */
  readonly id: string | null;
  readonly app: string;

  name: string;
  /** Who gets in from now on. Nobody is thrown out by this. */
  policy: PolicyName | Policy | Decide;
  base: string;
  /** With another one of these there's a new code. */
  internet: boolean;
  relay: Relay | null;
  /** Is the camera on? It's quicker if that's known. */
  scanning: boolean;
  /** Can somebody see the code? */
  onScreen: boolean;

  /** Find out who we are. start() does that, too. */
  load(): Promise<void>;
  /** From now on there's a code, for as long as there's room for one more, and devices that know each other connect by themselves. */
  start(): Promise<void>;
  /** Say goodbye to everybody, and be gone. */
  stop(): void;
  /** No code for a while, and nobody new. Whoever is here stays. */
  pause(): void;
  resume(): void;
  /** Another code instead of this one. */
  renew(): Promise<void>;
  /** What the camera has read, or somebody has pasted. If there's something to say about it, there's news. */
  scan(input: Uint8Array | string): Promise<ScanResult>;
  /** Join one of those that are `nearby`. */
  join(hub: Hub): Promise<ScanResult>;
  /** A link for somebody who is elsewhere: for one device, for a week. Null without the internet. cancel(): nobody has got it. */
  invite(options?: { base?: string }): { link: string; cancel(): void } | null;
  /** To all, to one, or to some. Returns how many it went out to. */
  send(data: any, to?: Device | Device[]): number;
  /** Say goodbye to all, to one, or to some. */
  disconnect(who?: Device | Device[]): void;
  /** Those that somebody here has said goodbye to may come back. */
  reconnect(): void;
  /** Look for direct ways now, instead of in a while. */
  lookAgain(): void;
  forget(id: string): Promise<void>;
  /** Forget everyone, and be somebody else from now on. */
  forgetAll(options?: { remember?: boolean }): Promise<void>;
  /** What an RTCPeerConnection for sound or pictures to this device needs, so that it goes the same way. */
  serversFor(device: Device): RTCIceServer[];

  /** Returns a function that ends it. */
  on<K extends keyof Events>(type: K, fn: (detail: Events[K]) => void): () => void;
  once<K extends keyof Events>(type: K): Promise<Events[K]>;
}

export const MAX_MESSAGE_BYTES: number;
