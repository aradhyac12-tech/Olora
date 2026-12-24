# Third-party notices

## Figtree font
`web/fonts/`. Copyright 2022 The Figtree Project Authors. SIL Open Font License 1.1: `web/fonts/figtree.LICENSE.txt`.

## Astryx neutral theme (design token values)
The colour, radius and type values in `web/styles.css` are adapted from the neutral theme of Astryx (https://github.com/meta/astryx). No Astryx code or package is included.

MIT License

Copyright (c) 2026 Meta Platforms, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## libphonenumber-js
Phone number parsing and validation (server and browser). MIT licence (catamphetamine/libphonenumber-js); metadata derived from Google's libphonenumber (Apache-2.0). Version pinned in package-lock.json.

## OLOra Tap (QR code)

- **qrcode-generator 2.0.4** (Kazuhiko Arase), MIT licence, vendored unchanged as `web/qr-gen.js`. Draws the Tap QR code in the browser. "QR Code" is a registered trademark of DENSO WAVE INCORPORATED.
- **jsQR 1.4.0** (Cosmo Wolfe), Apache License 2.0, vendored unchanged as `web/qr-scan.js`. Reads a QR code from the camera on browsers that have no built-in `BarcodeDetector`. Loaded only when the person taps "Scan their code" on such a browser. Licence text: https://www.apache.org/licenses/LICENSE-2.0

## Photo and document checks (`apps/api`)

- **YuNet** face detection model (Shiqi Yu, OpenCV Zoo), MIT licence, input size changed; also in `web/face-net.bin` for the camera guide, saved as 16-bit numbers. **SFace** face recognition model (Yaoyao Zhong, OpenCV Zoo), Apache License 2.0, unchanged. **ocrb_int** reading model (Shreeshrii), Apache License 2.0, unchanged. Licence texts are in `apps/api/models`.
- **onnxruntime-web** (Microsoft), MIT. **jpeg-js** (Eugene Ware and contributors), BSD-3-Clause. **tesseract.js-core** (Tesseract authors, tesseract.js contributors), Apache License 2.0.
- **eng** reading model (tesseract-ocr/tessdata_fast), Apache License 2.0, unchanged. **@cornerstonejs/codec-openjpeg** (Chris Hafey and contributors), MIT, containing **OpenJPEG**, BSD-2-Clause: opens the JPEG 2000 photo of a passport chip.
- **zxing-wasm** (Ze-Zheng Wu), MIT, containing **zxing-cpp**, Apache License 2.0: reads the barcode on the back of a licence, on the server.
- **sharp** (Lovell Fuller and contributors), Apache License 2.0, with prebuilt **libvips**, LGPL-3.0-or-later, as a separate library: opens and makes smaller the photos imported from a gallery, on the server.
- **libheif-js** (Kiril Vatev), containing **libheif** and **libde265** (struktur AG), LGPL-3.0: opens HEIC photos, on the server. Used unchanged as a separate npm package and WebAssembly file, so anyone can replace it. HEVC, the format inside HEIC, is covered by patents in some countries; the owner should decide whether that matters where Olora is offered.
- Test portraits `apps/api/tests/fixtures/face-a.jpg` and `face-b.jpg`: official portraits by the United States government, public domain. The people shown have no connection to Olora.

## Passport chip (Android app only, `plugins/chip`)

- **JMRTD** (org.jmrtd:jmrtd) and **SCUBA** (net.sf.scuba:scuba-sc-android), GNU Lesser General Public License. Used unchanged as separate libraries, fetched from Maven Central when the app is built. Source: https://jmrtd.org. Anyone may rebuild the app with another version: the version is one line in `plugins/chip/android/build.gradle`.
- **Bouncy Castle** (org.bouncycastle), MIT-style licence.
- Country signing certificates are not part of this repository. An administrator loads the official list, under the terms of whoever publishes it.
