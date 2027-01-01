# Using pair2peer in your own app

pair2peer connects devices from a web page, and decides who gets in. You get an encrypted line from one device to the other. What goes over it is up to your
app.

- **One scan**, with any phone's camera, and two devices are connected. On the same network no server is involved.
- **Who gets in** is a setting: anyone with the code, only those whose number somebody types in, or whatever your app decides.
- **They find each other again.** Devices that have met connect by themselves the next time, and hubs in the network show up without any code.
- **It says why** when it doesn't work, in plain words, and what to do about that on which of the two devices.
- **Up to eight devices**, everyone linked to everyone.

It's one file of 170 KB (63 KB compressed) with no dependencies. The [demo](https://alexandrosm.github.io/pair2peer/) runs on it. There's also a
[small example](https://alexandrosm.github.io/pair2peer/example/), a note that is the same on all devices, with
[20 lines of script](../example/index.html).

## Start

```html
<div id="connect"></div>

<script type="module">
  import { Pair2Peer } from './pair2peer.js';
  import { mountPanel } from './panel.js';

  const p = new Pair2Peer({ app: 'Chess' });
  mountPanel(p, document.querySelector('#connect'));       // the code, the camera, and all that people have to be told

  p.on('device', device => device.send({ hello: 'there' }));
  p.on('message', ({ device, data }) => console.log(device.name, 'says', data));
  p.start();
</script>
```

Open that page on two devices and scan one with the other. The page has to be the same address on both, since the code is a link to it.

**Trying it on one computer:** tap *Send a link* in one tab, and open it in another. That takes the option `remember: false`. Without it, two tabs of one browser are the same device.

**Get it** in one of these ways:

- Copy the files you need next to your page: [`pair2peer.js`](https://alexandrosm.github.io/pair2peer/lib/pair2peer.js) and, if you want them,
  [`panel.js`](https://alexandrosm.github.io/pair2peer/lib/panel.js), [`qr.js`](https://alexandrosm.github.io/pair2peer/lib/qr.js) and
  [`words.js`](https://alexandrosm.github.io/pair2peer/lib/words.js). Each works on its own. No build step.
- `npm install github:alexandrosm/pair2peer`, then `import { Pair2Peer } from 'pair2peer'`, and likewise `pair2peer/panel`, `pair2peer/qr`, `pair2peer/words`.

Everything has [types](../src/types/pair2peer.d.ts), which are also the full list of what there is.

**The page** has to come from `https://` or `localhost`, or browsers give it no camera and it remembers nobody. Make it work offline with a service worker, and from
then on nothing but the devices is needed.

## Who gets in

```js
new Pair2Peer({ app: 'Chess', policy: 'careful' });
```

| `policy` | has your code | has only found this device | for |
|---|---|---|---|
| `home` (if you say nothing) | is in | somebody has to let it in | a household |
| `party` | is in | is a guest | anyone who is here |
| `exhibit` | is a guest | is a guest | visitors, everyone on their own |
| `careful` | somebody has to let it in | likewise | where others may see the code |
| `closed` | stays out | stays out | nobody new |

Whoever has been in before is in again, except that `careful` wants to have been sure once. To let one in, somebody types the number that it shows. That proves that these two are connected
to each other, with nobody in between. [More on that](design.md#connecting-and-getting-in).

Your own, in the same terms: `policy: { code: 'guest', found: 'no', apart: true }`.

Or a function. It may take its time, up to two minutes, and nothing gets through meanwhile:

```js
new Pair2Peer({
  app: 'Chess',
  policy: async ({ name, known, code, device }) => known || await myDialog(`Play with ${name}?`),       // true, false, 'guest' or 'ask'
});
```

`ask` hands it on to the number. The name is what the device says about itself, and anybody can say anything, so don't go by that alone. `p.policy` can be changed at any
time. It goes for those who come after that.

## Devices

```js
p.on('device', device => { … });                 // can be used from now on
p.on('left', ({ device, back }) => { … });       // and this one can't any more. back: it's likely to return by itself
p.on('message', ({ device, data }) => { … });

p.devices                                        // those that can be used now
p.send(data)                                     // to all of them
device.send(data)                                // to this one
device.on('message', data => { … });
device.disconnect()
```

`data` is anything that JSON can say, or bytes (`Uint8Array`), up to 256 KB. It arrives as it was, in order, and nothing gets lost as long as the device is there. For more, or
for sound and pictures, there's `device.pc`, its `RTCPeerConnection`.

A device has a `name`, an `id` that stays the same, `about` (what it says about itself, see the option of the same name), and `check`: six characters that both screens can show to make sure that
nobody is in between.

**Coming back.** A device that has left without saying goodbye is expected back, and connects by itself. There's a new `device` for it then, with the same `id`. After `disconnect()` it stays away until
`p.reconnect()`. `p.known` lists those that are remembered, and `p.forget(id)` does what it says.

**More than two.** Whoever scans one of them is connected to all. With `max: 2` there's room for one other device only, and no code once it's here.

## Your own screen

`panel.js` is for a quick start. Everything in it can be done by your app, and in any language. The demo does it all by itself.

```js
import { Scanner, drawCode } from './qr.js';
import { wordsFor } from './words.js';

const say = wordsFor({ app: 'Chess' });
const camera = new Scanner(video, { onCode: bytes => p.scan(bytes) });

p.on('code', code => drawCode(canvas, code));
scanButton.onclick = () => camera.start();                          // browsers want a tap

p.on('change', () => { status.textContent = say.state(p).text; });  // "Scan this code with the other phone", …
p.on('news', news => toast(say.news(news).text));                   // "That code is more than an hour old, …"

p.on('trouble', trouble => {                                        // it didn't connect
  if (!trouble) return dialog.close();
  const { title, text, steps, allow } = say.trouble(trouble);
  …                                                                 // then trouble.again(), or trouble.allow() if there's something to allow
});

p.on('door', door => {                                              // somebody waits to be let in, here or there
  if (door.over) return dialog.close();
  if (door.number) …                                                // it's us: show them this number
  if (door.asks) …                                                  // it's them: door.enter(number) or door.refuse()
});
```

`change` comes whenever anything may look different, so the simplest app draws everything again from `p.state`, `p.code`, `p.devices`, `p.doors`, `p.nearby` and `p.trouble`.

- **The second scan.** Mostly one is enough. If it isn't, `p.state` is `scanned` on the device that was scanned: now it has to scan the other one. So have a camera at hand on both.
- **A code isn't always a link.** With a hub that has a Wi-Fi of its own it's what gets a phone into that, and then `code.wifi` has the name. `drawCode(canvas, code)` and `say.state(p)` take care of it. Your page comes up there by itself, if the
  hub hands it out.
- **Hubs** in the network are in `p.nearby`: `p.join(hub)`. A [hub](../hub/README.md) is a computer that's always there, and can hand out your page where there's no internet. One that the device has been in before is in the list
  as `found: 'away'` when it isn't in this network, and can be joined from there. If this device owns one, because it was the first to get in or another owner wants it so, the hub's `device.manage` has all that an owner can do: `setPolicy('party')`,
  `throwOut(id)` and more, and `people`, which are those that have been in. Otherwise it's null.
- **Somebody who isn't here**: `p.invite()` returns a link. It lets in one device, from anywhere, for a week.
- **Only a relay in between.** If two devices can't reach each other directly, they meet through a relay on the internet, find out why, and go on looking for a direct way. Your app doesn't get such a
  device until there is one, or until somebody on both has said to use it all the same: it's in `p.pending`, `say.way(device)` says what's in the way, and `device.useRelay()` is the yes. With
  `indirect: true` nobody is asked.

## What goes over the internet

Nothing, with `internet: false`. Then the devices have to be on the same network, and only those take part.

Otherwise pair2peer uses public servers where they help: a few that pass on short encrypted messages (MQTT and Nostr), one of Google's that tells a device its address, and a free relay. They learn
the addresses of the two and that they have something to say to each other, but nothing of what it is, and nobody has to have an account anywhere. None of them is needed on the same network, and none of them is ours, so
any can be gone one day. Give your own TURN server as `relay: { urls, username, credential }`. [Protocol 1.5 and 1.6](protocol.md#15-through-a-relay-and-over-the-internet)
have the details.

## Good to know

- **It takes the page being open** on both. Browsers have no way to connect to a closed page.
- **The same `app` on both.** Others hear that this isn't for them. Two apps at the same web address don't get in each other's way either: each has its own memory.
- **Safari forgets.** After seven days of use without a visit it deletes what a page has kept, the devices it knows included, unless the page is on the Home Screen.
- **Browsers.** Tested with Chrome, Firefox and WebKit, Safari's engine. Meeting again without a scan takes Chrome on one side. More in the [README](../README.md#what-works-today).
- **Where people have shut things off.** With all cookies blocked it works as well, but remembers nobody. Without WebRTC, as on an iPhone in Lockdown Mode, nothing can connect: then `p.state` is
  `unable`, and `say.state(p)` says what to do about it.
- **Android 17** keeps Chrome off the Wi-Fi until somebody allows *Nearby devices*. That's a `trouble`, and `trouble.allow()` asks for it.
- **It may still change.** There's no version 1 of the package yet, and it isn't on npm. What devices say to each other stays compatible.
- **It has no license yet**, so all rights are reserved for now.
