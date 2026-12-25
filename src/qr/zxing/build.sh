#!/bin/sh
# Makes qr.wasm: ZXing-C++'s QR reader without everything else (230 KB instead of 960).
# Only needed to update it. On Ubuntu 24.04:
#
#   sudo apt install clang lld wasi-libc libc++-dev-wasm32 libclang-rt-dev-wasm32
#   src/qr/zxing/build.sh && npm test
set -eu
here=$(cd "$(dirname "$0")" && pwd)
TAG=v3.2.2
COMMIT=16f1d281f280700abb73ea14b16f6af197a98a09
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"        # relative paths from here on, so that the result is the same every time
cp "$here/qr.cpp" "$here/Version.h" .
git -c advice.detachedHead=false clone -q --depth 1 --branch "$TAG" https://github.com/zxing-cpp/zxing-cpp.git zxing
[ "$(git -C zxing rev-parse HEAD)" = "$COMMIT" ] || { echo "$TAG is not $COMMIT any more" >&2; exit 1; }
git -C zxing apply "$here/no-exceptions.patch"
src=zxing/core/src
flags="--target=wasm32-wasi -O2 -std=c++20 -fignore-exceptions -fno-rtti -ffunction-sections -fdata-sections -flto -DNDEBUG -DZXING_INTERNAL -I$src -I."
sources=qr.cpp
for f in Barcode BarcodeFormat BinaryBitmap BitArray BitMatrix BitSource CharacterSet ConcentricFinder Content ECI Error \
  GlobalHistogramBinarizer GridSampler GTIN HRI HybridBinarizer JSON LocalGrid PerspectiveTransform ReadBarcode ReedSolomon \
  ResultPoint TextDecoder Utf WhiteRectDetector qrcode/QRBitMatrixParser qrcode/QRCodecMode qrcode/QRDataBlock \
  qrcode/QRDecoder qrcode/QRDetector qrcode/QRErrorCorrectionLevel qrcode/QRFormatInformation qrcode/QRReader qrcode/QRVersion
do sources="$sources $src/$f.cpp"; done
objects=
for f in $sources; do
  o=$(basename "$f" .cpp).o
  clang++ $flags -c "$f" -o "$o"
  objects="$objects $o"
done
clang++ $flags -mexec-model=reactor -nostartfiles -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all -Wl,-z,stack-size=262144 \
  -Wl,--export=room,--export=read,--export=result,--export=__wasm_call_ctors $objects -o qr.wasm
cp qr.wasm "$here/"
sha256sum "$here/qr.wasm"
