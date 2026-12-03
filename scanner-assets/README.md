# On-device scanner assets

These browser assets are served from the Attendify origin. The service worker precaches them, including PDFium, so previously cached installations can scan offline.

- `tesseract.min.js`, `worker.min.js` and their notices are the published Tesseract.js 7.0.0 browser distribution.
- `tesseract-core-lstm.wasm.js` and `tesseract-core-simd-lstm.wasm.js` come from the matching `tesseract.js-core` 7.0.0 distribution. The worker picks SIMD only when the browser validates a small WebAssembly SIMD probe.
- `lang/eng.traineddata.gz` is the `4.0.0_best_int` English data shipped by `@tesseract.js-data/eng`.
- `pdfium.mjs` is a minified browser ESM bundle of `export { PDFiumLibrary } from "@hyzyla/pdfium/inline";` using `@hyzyla/pdfium` 3.0.0. The inline entry embeds the PDFium WebAssembly and loads from the same origin.

To update the assets, take the corresponding distributed files from pinned package versions, bundle the PDFium entry with esbuild using browser platform and ESM output, refresh the notices, bump the service-worker cache version, and run the offline scanner smoke test. The runtime does not resolve packages from a CDN.

Upstream sources and notices:

- [Tesseract.js](https://github.com/naptha/tesseract.js)
- [Tesseract.js Core](https://github.com/naptha/tesseract.js-core)
- [Tesseract language data](https://github.com/tesseract-ocr/tessdata_best)
- [PDFium WASM wrapper](https://github.com/hyzyla/pdfium)
- [PDFium license](https://pdfium.googlesource.com/pdfium/+/refs/heads/main/LICENSE)

