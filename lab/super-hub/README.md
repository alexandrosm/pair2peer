# Super-hub lab: a member that is always there

A small program that joins pair2peer groups as a member with abilities no web page can have
([design](../../docs/design.md#phones-as-hubs)): one code that always works, and a drawing that is
still there when everyone has left. Phones need nothing new for it.

```sh
cd lab/super-hub && npm install && node hub.mjs
```

It prints a QR code. Scan it with a phone's camera, or in the app. With *Groups* on (Experiments), the
phone is also linked to everyone else at the hub, and shows the hub's code when you add a device.

- Give the computer a fixed address in the router: the code contains it. `--address` and `--port`
  override what it finds.
- `state/` holds the hub's key and code. Printed codes depend on it, so keep it, and keep it private.
- Anyone who has seen the code and is on the network can join. There is no list of members to manage,
  and no way to remove somebody, yet: delete `state/` for a new code.
- It needs `openssl`, and `node-datachannel` (libdatachannel, MPL 2.0), which has builds for Linux,
  macOS and Windows.

`test.mjs` runs it against the app in Chrome, and `separate.mjs` (root, Linux) with phones that each
have an address of their own. Both also run with Chrome's coming ban on changed ICE credentials.
Measured on one machine, from scan to joined: 0.10 s, or 0.31 s under the ban. Nothing here has run
with real phones yet.
