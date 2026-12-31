# Super-hub lab: a member that is always there

A small program that joins pair2peer groups as a member with abilities no web page can have
([design](../../docs/design.md#phones-as-hubs)): one code that always works, phones that find it without one, and a drawing that is
still there when everyone has left. Phones need nothing for it but the app. Any other app that uses [the package](../../docs/package.md) can use the hub as well:
it finds it in the same way, and there each device meets only those with the same app.

```sh
cd lab/super-hub && npm install && node hub.mjs --name Spark
```

It prints a QR code. Scan it with a phone's camera, or in the app. The phone is then also linked to
everyone else at the hub, and shows the hub's code for the next device. Or open the app on a phone in the same network: after a second or two the hub is on
its screen, and a tap connects. What you draw with everyone, or with the
hub alone, is there again the next time.

## Who gets in

That's a question of its own, and the [policy](../../docs/design.md#connecting-and-getting-in) answers it, however a phone has got here.

```sh
node hub.mjs --policy party            # now, and from then on. If the hub is running already, that one changes
node hub.mjs --throw-out               # who has been in
node hub.mjs --throw-out "Pixel 8"     # not any more, whatever code it has
```

| | with the code | without, found by itself | |
|---|---|---|---|
| `home` | in | shows a number. Somebody who is in types that in | the default |
| `party` | in | in as a guest | for as long as they stay |
| `exhibit` | in as a guest | in as a guest | everyone on their own: they don't meet |
| `careful` | shows a number | shows a number | the first one that has the code is in, so that there's somebody to type |
| `closed` | no | doesn't find it | only those that have been in before |

Something else? Put your own answers into `state/policy.json`, such as `{ "policy": { "code": "guest", "found": "no", "apart": true } }`. They are `member`, `guest`,
`ask` and `no`. If they make no sense, nobody new gets in.

Members are remembered, and get in again without anything. They can let others in. Guests can't, get no code to pass on, and are forgotten when they
leave, with what they have drawn alone with the hub. Whoever was told no is told so for ten more minutes. After three of those, strangers don't find the
hub for a while.

## How it's made

| | |
|---|---|
| `hub.mjs` | who gets in, and what the members have there |
| `front.mjs` | how phones connect: one UDP port for any number of them ([protocol 1.3](../../docs/protocol.md#13-one-scan-between-strangers)). It knows nothing of policies |
| `nameplate.mjs` | how phones find it: UDP port 4435 and mDNS ([protocol 1.8](../../docs/protocol.md#18-the-nameplate-finding-a-hub-without-a-code)) |
| `people.mjs` | who has been in, and the policy: `state/people.json` and `policy.json`, which the hub looks at for everyone who comes |
| `store.mjs` | the drawings |

- `state/` holds the hub's key and code. Printed codes depend on it, so keep it, and keep it private.
- A code stays good when the router gives the computer another address, as long as phones find it by itself. `--address` and `--port`
  override what it finds.
- A firewall on the computer has to let in UDP on ports 4434 and 4435, and 5353 for mDNS.
- It needs `openssl`, and `node-datachannel` (libdatachannel, MPL 2.0), which has builds for Linux,
  macOS and Windows.

## Tests

`test.mjs` runs it against the app in Chrome, also with Chrome's coming ban on changed ICE credentials.
`policies.mjs` tries every policy, a hub that has moved, one that throws somebody out, and phones that get there twice at once, in Chrome, and with `BROWSER=firefox` or `webkit` in
those (`STRICT=1`: with that ban).
`npm run test:browsers` in the project has all three join with one
scan. Nothing here has run with real phones yet.

In all of that, 44 of 44 situations went as they should. With hub and phone on networks of their own, joined by a switch (December 2026, 6 tries each):

| | sees the hub after opening the page | in after a tap | in with a code that has an old address |
|---|---|---|---|
| Chrome | 1.3 to 1.7 s | 0.3 to 0.4 s | 0.9 s |
| Chrome with its coming ban | 1.3 to 1.5 s | 0.4 s | 0.9 s |
| Firefox | 1.1 to 1.3 s | 0.1 to 0.2 s | 0.6 to 0.7 s |
| WebKit | 2.7 to 2.9 s | 0.5 to 0.6 s | 1.3 to 2.4 s |
