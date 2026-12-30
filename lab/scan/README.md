# Scan lab: which QR reader

How far away, how tilted and how unsteady can a phone be, and still read the code? Nobody can hold a
real phone the same way four hundred times, so `frames.mjs` computes what its camera would see:
another phone's screen with the app's own code (5.9 cm wide, with as many bytes as on the live site: 42, or `--bytes`), through
a 1280×720 camera that sees 67 degrees, with perspective, blur, noise and a screen brighter than the
room. `bench.mjs` gives those pictures to a reader, or real photos.

    node lab/scan/bench.mjs frames --cm 20,30,40 --each 40 --readers app,jsqr@720 --set tilt=12,shake=1,softness=0.8
    node lab/scan/bench.mjs photos <folder> --readers app@1280

`app` is the reader in the app: ZXing-C++ 3.2.2, only its QR reader, compiled to WebAssembly
(`src/qr/zxing`). `jsqr@720` is what 3.13 had, with pictures shrunk to 720 pixels. For readers other than
`app`, set `READERS` to a folder with `npm install jsqr qr zxing-wasm sharp`.

Share of pictures read, 40 for each distance, December 2026. (The code had 41 modules a side and a margin of 4 then, and there was a little more white below it:
`--bytes 72 --set pad=4`.)

| | 12–20 cm | 25 | 30 | 35 | 40 | 45 | 50 | 60 cm | median time |
|---|---|---|---|---|---|---|---|---|---|
| steady hand, tilted up to 12°: jsQR | 100% | 98% | 82% | 45% | 2% | 0 | 0 | 0 | 31 ms |
| **ZXing** | 100% | 100% | 100% | 100% | 100% | 100% | 68% | 0 | 7 ms |
| shaky and noisy, up to 15°: jsQR | 98–100% | 95% | 28% | 0 | 0 | 0 | 0 | 0 | 35 ms |
| **ZXing** | 100% | 100% | 88% | 40% | 0 | 0 | 0 | 0 | 8 ms |
| steady, tilted up to 35°: jsQR | 100% | 68% | 75% | 32% | 0 | 0 | 0 | 0 | 31 ms |
| **ZXing** | 100% | 100% | 100% | 100% | 100% | 82% | 35% | 0 | 7 ms |

There was no picture that only jsQR could read, and no wrong reading. Of 536 real photos (BoofCV's QR
collection) jsQR read 31% at 720 pixels, ZXing 71% at 1280; of those taken of screens 2 and 17 out of 17.

What we learned:

- **Resolution was half of it.** jsQR takes too long at 1280×720, so the app shrank every picture. ZXing
  reads the full one in a quarter of the time.
- **A reader without exceptions must not stop at nonsense.** Noise sometimes passes the error correction
  and then says something impossible. ZXing throws there and goes on with the next candidate. Compiled to
  WebAssembly without exceptions it stopped instead, and lost that picture: 22 of the 536 photos.
  `src/qr/zxing/no-exceptions.patch` has it take note and go on.
- **A smaller code would help less.** Two QR versions smaller gives a fifth more distance and takes a new
  code format. With a steady hand the reader alone gave four fifths.

## The picture itself

Since 4.10 there is such a format ([protocol 2.7](../../docs/protocol.md#27-the-code-on-screen-since-410)). How far away can the code be, so that half of the pictures are still
read? With the app's reader, a steady hand (as above) and the same 5.9 cm on the screen, 24 pictures for each distance:

| Modules a side | margin of 4 | margin of 2 |
|---|---|---|
| 41, up to 4.9 | 52 cm | 57 cm |
| **33, on phones since 4.10** | 63 cm | **71 cm** |
| 29, if the link were 11 bytes shorter and most of the fingerprint came over the network | | 78 cm |
| 25, with a link of 17 characters and all that could be left out left out | | 90 cm |

**The margin.** The standard asks for 4 modules of white. Four readers (ZXing-C++, two in OpenCV 5, and `qr`) read codes with 2 and with 1 at 20 to 50 cm as often as with 4, or
more often, because the modules are bigger in the same space. That goes for a code with the app's blue band right below it, and for one that fills
the screen up to its dark edge (`across=6.6`). With no margin at all three of them read nothing, and the app's own 1 in 6. So the app draws 2. Not tested: the camera apps of
iPhones and Android.

**Error correction.** One level more in a picture of the same size (`level=1` instead of `level=0`) is worth about 2 cm. It helps where a lamp is mirrored in the glass, but only
if that spot is large: with 0.8 cm radius, 62% instead of 30% of the codes with 33 modules were read, and with up to 0.6 cm there was no difference (`glare=0.8`). It takes
the room of 16 bytes at 33 modules, and of 22 at 37. So it gets only what is left over.
