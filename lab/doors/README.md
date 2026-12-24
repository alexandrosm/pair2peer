# Fewer sockets for a knocked reply

A socket used to say one bit: it calls the door or it doesn't. With several doors in the code it can
choose which to call, so 3 doors make 2 bits and 7 make 3. Calling combinations doesn't work: once
one door answers, browsers mostly stop calling the rest.

Sockets needed, with 12 to spare (`doors.mjs`; 5 of 5 complete for each pair of Firefox or WebKit
listening and Chrome, Firefox or WebKit calling, with 1, 3 and 7 doors):

| Message | bits | 1 door | 3 | 7 |
|---|---|---|---|---|
| Today: certificate (SHA-1) and check | 176 | 188 | 94 | 63 |
| When Chrome can't choose credentials: ufrag and password too | 344 | 356 | 178 | 119 |
| The same, if the knocking connection becomes the real one | 320 | 332 | 166 | 111 |

`same.mjs` tests the last row: the door already knows the caller's ufrag, so it needn't be sent. The
data section, which Chrome puts last, connects to the offer, and the others knock.

Built into the app with 3 doors: up to a third quicker than with one, on one computer. Each extra door
adds a port to the code, about 2 bytes at best (the format takes about 5), and 3 take the QR code from
version 5 to 6, 41 modules a side instead of 37. Less
can't be said: 160 bits is the shortest certificate fingerprint that browsers accept, and Firefox
needs the caller's password, 144 bits, to call back. It doesn't help Safari's engine up to 26: there
nearly all calls went missing even from 30 sockets.
