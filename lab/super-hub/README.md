# Super-hub lab: a member that is always there

A small program that joins pair2peer groups as a member with abilities no web page can have
([design](../../docs/design.md#phones-as-hubs)): one code that always works, and a drawing that is
still there when everyone has left. Phones need nothing new for it.

```sh
cd lab/super-hub && npm install && node hub.mjs
```

It prints a QR code. Scan it with a phone's camera, or in the app. The phone is then also linked to
everyone else at the hub, and shows the hub's code for the next device. What you draw with everyone, or with the
hub alone, is there again the next time.

- Give the computer a fixed address in the router: the code contains it. `--address` and `--port`
  override what it finds.
- `state/` holds the hub's key and code. Printed codes depend on it, so keep it, and keep it private.
- Anyone who has seen the code and is on the network can join. There is no list of members to manage,
  and no way to remove somebody, yet: delete `state/` for a new code.
- It needs `openssl`, and `node-datachannel` (libdatachannel, MPL 2.0), which has builds for Linux,
  macOS and Windows.

`test.mjs` runs it against the app in Chrome, also with Chrome's coming ban on changed ICE credentials.
`npm run test:browsers` in the project runs it with Firefox and WebKit too: all three join with one
scan. Nothing here has run with real phones yet.
