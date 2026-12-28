# Mail lab

Two devices that can't call each other write to each other first, through public servers that pass on short messages: MQTT brokers and Nostr
relays ([protocol 1.6](../../docs/protocol.md#16-by-mail-one-scan-or-one-link-on-any-network)). The list is in
[`src/net/mail.js`](../../src/net/mail.js).

`server.mjs` is a stand-in for both kinds, without dependencies but for checking signatures. The tests use it, so that they never bother the
real ones. It is as strict as those: it turns away events that are badly signed or dated more than a minute ago.

    node lab/mail/server.mjs --port 4848

Are the real ones still there, and does the app get by with them?

    npm run build && node lab/mail/public.mjs

## What they are like

Asked from a machine of GitHub's in the USA, in December 2026, out of a browser:

- Of the 30 Nostr relays that [Trystero](https://github.com/dmotz/trystero) 0.27 has in its list, 27 took a connection, and 25 of these passed
  letters on, mostly within 0.3 s. One takes only ten letters a minute, and one none of this kind. Of eight other well-known ones, four worked.
- Of four public MQTT brokers all worked (EMQX, HiveMQ, Mosquitto and shiftr.io), within 0.13 to 0.23 s. They are in Europe.
- Letters of 6 kB are fine everywhere. Events dated 4 or 10 minutes ahead were taken by all that worked, and those dated 110 seconds ago
  turned away by most (*ephemeral event expired*). So the app dates them 5 minutes ahead.
- After ten minutes without a word most lines were still up and passed letters on. Six had been hung up, the first after 2 minutes. The app says
  something every 40 seconds, and calls again if need be.

The app's list has 13 of them: both kinds in turns, near and far, run by different people. It connects to the first four that work.

**With the app**, from the same place: two phones that can only meet at the real relay were connected 2.1 s after one scan, of which 1.2 s are
for the direct way to show itself, and 1.3 s after one link was opened, loading the app included. (`node lab/mail/public.mjs` tries that.)
The first server passed letters on 0.8 s after the app had started.
