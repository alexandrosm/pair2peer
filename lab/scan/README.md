# Scan lab: which QR reader

How far away, how tilted and how unsteady can a phone be, and still read the code? Nobody can hold a
real phone the same way four hundred times, so `frames.mjs` computes what its camera would see:
another phone's screen with the app's own code (5.9 cm wide, QR version 6 as on the live site), through
a 1280×720 camera that sees 67 degrees, with perspective, blur, noise and a screen brighter than the
room. `bench.mjs` gives those pictures to a reader, or real photos.

    node lab/scan/bench.mjs frames --cm 20,30,40 --each 40 --readers app,jsqr@720 --set tilt=12,shake=1,softness=0.8
    node lab/scan/bench.mjs photos <folder> --readers app@1280

`app` is the reader in the app: ZXing-C++ 3.2.2, only its QR reader, compiled to WebAssembly
(`src/qr/zxing`). `jsqr@720` is what 3.13 had, with pictures shrunk to 720 pixels. For readers other than
`app`, set `READERS` to a folder with `npm install jsqr qr zxing-wasm sharp`.

Share of pictures read, 40 for each distance, December 2026:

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
