const scope = new URL(self.registration.scope)
const index = new URL('index.html', scope)
const cachePrefix = 'gradewise-pages:' + scope.pathname + ':'
const cacheName = cachePrefix + BUILD_VERSION

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    await cache.addAll(BUILD_FILES.map(file => new Request(new URL(file, scope), { cache: 'reload' })))
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return

  // Keep the HTML and hashed assets on the same cached release for open tabs.
  const isAppEntry = request.mode === 'navigate' && (url.pathname === scope.pathname || url.pathname === index.pathname)
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    return await cache.match(isAppEntry ? index : request) ?? fetch(request)
  })())
})
