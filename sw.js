// Retire the old offline worker at its original URL for existing installs.
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await caches.delete('glowmore-fgms-cloud-build-4-5-3-modular');
    await self.registration.unregister();
  })());
});
