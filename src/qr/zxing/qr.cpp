// ZXing's QR reader and nothing else: the pixels of a picture in, the bytes of the code in it out.
// build.sh makes qr.wasm from this; ../reader.js runs it.

#include "BarcodeData.h"
#include "BinaryBitmap.h"
#include "HybridBinarizer.h"
#include "ImageView.h"
#include "ReaderOptions.h"
#include "qrcode/QRReader.h"

#include <algorithm>
#include <cstdint>
#include <vector>

using namespace ZXing;

// Compiled without exceptions. ZXing throws where a code that passed its error correction still makes no
// sense; no-exceptions.patch makes it note that and go on. Nothing else should throw, but if it does:
// stop there, and the page starts the reader anew.
extern "C" void* __cxa_allocate_exception(size_t) noexcept { __builtin_trap(); }
extern "C" void __cxa_throw(void*, void*, void (*)(void*)) { __builtin_trap(); }
extern "C" int __cxa_thread_atexit(void (*)(void*), void*, void*) noexcept { return 0; }   // nothing ends here

static std::vector<uint8_t> pixels, found;

extern "C" {

/** Makes room for a picture of `size` bytes. Returns where to write it. */
uint8_t* room(int size)
{
	if ((int)pixels.size() < size) pixels.resize(size);
	return pixels.data();
}

uint8_t* result() { return found.data(); }

/**
 * Reads the picture written to room(), RGBA as a canvas has it. `inverted`: look for light on dark.
 * Returns how many bytes the code holds, from result() on, or 0 if there is none.
 */
int read(int width, int height, int inverted)
{
	uint8_t* grey = pixels.data();   // in place, since grey takes a quarter of the room
	for (int i = 0, n = width * height; i < n; i++) grey[i] = RGBToLum(pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]);

	ReaderOptions options;
	options.formats(BarcodeFormat::QRCode).tryHarder(true).tryRotate(true).tryInvert(false).maxNumberOfSymbols(1);
	QRCode::Reader reader(options);

	// At full size first, for small codes. Then ever smaller: that way a close or blurred one gets read.
	constexpr int N = 3;
	std::vector<uint8_t> smaller;
	for (int w = width, h = height;;) {
		HybridBinarizer bitmap(ImageView(grey, w, h, ImageFormat::Lum));
		if (inverted) {
			bitmap.getBitMatrix();   // it inverts only what is there already
			bitmap.invert();
		}
		for (auto& code : reader.read(bitmap, 1))
			if (code.isValid() && !code.content.bytes.empty()) {
				found.assign(code.content.bytes.begin(), code.content.bytes.end());
				return (int)found.size();
			}
		if (std::max(w, h) <= 500 || std::min(w, h) < N) return 0;
		const int sw = w / N, sh = h / N;
		std::vector<uint8_t> next(sw * sh);
		for (int y = 0; y < sh; y++)
			for (int x = 0; x < sw; x++) {
				int sum = N * N / 2;
				for (int ty = 0; ty < N; ty++)
					for (int tx = 0; tx < N; tx++) sum += grey[(y * N + ty) * w + x * N + tx];
				next[y * sw + x] = sum / (N * N);
			}
		smaller = std::move(next);
		grey = smaller.data();
		w = sw;
		h = sh;
	}
}

}
