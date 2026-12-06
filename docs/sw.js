// Saves the app's own files so it opens without internet. PDFs are never cached.
// The name changes whenever a file changes, which replaces the old copy.
const CACHE = 'pdf-cbt-ab65676d4d';
const FILES = [
 "./",
 "app.css",
 "app.js",
 "icon-192.png",
 "icon-512.png",
 "index.html",
 "manifest.webmanifest",
 "setup.js",
 "vendor/pdf.min.mjs",
 "vendor/pdf.worker.min.mjs",
 "vendor/standard_fonts/FoxitDingbats.pfb",
 "vendor/standard_fonts/FoxitFixed.pfb",
 "vendor/standard_fonts/FoxitFixedBold.pfb",
 "vendor/standard_fonts/FoxitFixedBoldItalic.pfb",
 "vendor/standard_fonts/FoxitFixedItalic.pfb",
 "vendor/standard_fonts/FoxitSerif.pfb",
 "vendor/standard_fonts/FoxitSerifBold.pfb",
 "vendor/standard_fonts/FoxitSerifBoldItalic.pfb",
 "vendor/standard_fonts/FoxitSerifItalic.pfb",
 "vendor/standard_fonts/FoxitSymbol.pfb",
 "vendor/standard_fonts/LiberationSans-Bold.ttf",
 "vendor/standard_fonts/LiberationSans-BoldItalic.ttf",
 "vendor/standard_fonts/LiberationSans-Italic.ttf",
 "vendor/standard_fonts/LiberationSans-Regular.ttf",
 "vendor/wasm/jbig2.wasm",
 "vendor/wasm/jbig2_nowasm_fallback.js",
 "vendor/wasm/openjpeg.wasm",
 "vendor/wasm/openjpeg_nowasm_fallback.js",
 "vendor/wasm/qcms_bg.wasm"
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.addAll(FILES.map(f => new Request(f, {cache: 'reload'}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(names => Promise.all(names.filter(n => n.startsWith('pdf-cbt-') && n !== CACHE).map(n => caches.delete(n))))
    .then(() => self.clients.claim()));
});

// The OCR files (about 10 MB) are only fetched when the user asks for the check; keep them once fetched.
const OCR = 'ocr-files';
async function ocrFile(request) {
  const cache = await caches.open(OCR);
  const saved = await cache.match(request);
  if (saved) return saved;
  const reply = await fetch(request);
  if (reply.ok) cache.put(request, reply.clone());
  return reply;
}

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  if (new URL(event.request.url).pathname.includes('/ocr/')) {
    event.respondWith(ocrFile(event.request));
    return;
  }
  event.respondWith(caches.open(CACHE)
    .then(cache => cache.match(event.request, {ignoreSearch: true}))
    .then(saved => saved || fetch(event.request)));
});
