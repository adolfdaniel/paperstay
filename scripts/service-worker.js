// This source is emitted with an immutable, SHA-256-verified production inventory.
const BUILD = /* BUILD_MANIFEST */ null
const PREFIX = 'local-pdf-assets:'
const OWN_PREFIX = `${PREFIX}${BUILD.version}:`
const ROOT = new URL(BUILD.base, self.location.origin).href
const MARKER = new URL('__offline_ready__', ROOT).href
const ASSETS = new Map(BUILD.entries.map((entry) => [
  new URL(entry.url, self.location.origin).href, entry.sha256,
]))
let preparing

async function valid(response, expected) {
  if (!response || !response.ok || response.type === 'opaque') return false
  const hash = await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer())
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('') === expected
}

async function readyCache(verify = false) {
  for (const name of (await caches.keys()).filter((name) => name.startsWith(OWN_PREFIX)).reverse()) {
    const cache = await caches.open(name)
    const marker = await cache.match(MARKER)
    if (!marker || await marker.text() !== BUILD.version) continue
    if (verify) {
      let complete = true
      for (const [url, hash] of ASSETS) {
        if (!await valid(await cache.match(url), hash)) {
          complete = false
          break
        }
      }
      if (!complete) {
        await cache.delete(MARKER)
        continue
      }
    }
    return cache
  }
  return undefined
}

async function prepare() {
  if (await readyCache(true)) return
  const name = `${OWN_PREFIX}${crypto.randomUUID()}`
  const cache = await caches.open(name)
  try {
    // Sequential downloads bound memory; failure leaves the last complete release untouched.
    for (const [url, hash] of ASSETS) {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 30_000)
      try {
        const response = await fetch(url, {
          cache: 'no-store', credentials: 'same-origin', redirect: 'error',
          signal: controller.signal,
        })
        if (!await valid(response, hash)) throw new Error('Asset verification failed')
        await cache.put(url, response)
      } finally {
        clearTimeout(timeout)
      }
    }
    await cache.put(MARKER, new Response(BUILD.version, {
      headers: { 'Content-Type': 'text/plain' },
    }))
    for (const previous of await caches.keys()) {
      if (previous.startsWith(OWN_PREFIX) && previous !== name) await caches.delete(previous)
    }
  } catch (error) {
    await caches.delete(name)
    throw error
  }
}

function prepareOnce() {
  preparing ??= prepare().finally(() => { preparing = undefined })
  return preparing
}

self.addEventListener('install', (event) => {
  event.waitUntil(prepareOnce())
  // Deliberately no skipWaiting: old-version tabs must all close first.
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    if (!await readyCache(true)) throw new Error('Incomplete offline application')
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && !name.startsWith(OWN_PREFIX)) await caches.delete(name)
    }
  })())
  // Deliberately no clients.claim: do not take over a page from another release.
})

self.addEventListener('message', (event) => {
  if (!['OFFLINE_STATUS', 'OFFLINE_PREPARE'].includes(event.data?.type)) return
  const port = event.ports[0]
  if (!port) return
  event.waitUntil((async () => {
    try {
      if (event.data.type === 'OFFLINE_PREPARE') await prepareOnce()
      port.postMessage({ version: BUILD.version, ready: Boolean(await readyCache(true)) })
    } catch {
      port.postMessage({ version: BUILD.version, ready: false })
    } finally {
      port.close()
    }
  })())
})

function navigationRecovery() {
  const nonce = crypto.randomUUID().replaceAll('-', '')
  return new Response(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Repair Local PDF offline application</title>
</head>
<body>
  <main>
    <h1>Offline application unavailable</h1>
    <p>Required application assets are missing or incomplete. Reconnect, then explicitly repair the offline application. No documents are uploaded or stored by this repair.</p>
    <button id="offline-repair" type="button">Repair offline application</button>
    <p id="offline-repair-status" role="status">Repair downloads and verifies application assets only. Nothing is downloaded until you choose Repair offline application.</p>
    <noscript>Enable JavaScript to repair the application.</noscript>
  </main>
  <script nonce="${nonce}">
    const button = document.getElementById('offline-repair');
    const status = document.getElementById('offline-repair-status');
    button.addEventListener('click', () => {
      if (button.disabled) return;
      const worker = navigator.serviceWorker.controller;
      if (!worker) {
        status.textContent = 'No application worker is controlling this page. Close all Local PDF tabs, then reopen while connected.';
        return;
      }
      button.disabled = true;
      status.textContent = 'Downloading and verifying application assets. Keep this page open…';
      const channel = new MessageChannel();
      const failed = () => {
        clearTimeout(timeout);
        channel.port1.close();
        button.disabled = false;
        status.textContent = 'Repair failed. Reconnect and try again. If the application was updated, close all Local PDF tabs and reopen.';
      };
      const timeout = setTimeout(failed, 600000);
      channel.port1.onmessage = (event) => {
        if (event.data?.ready !== true || event.data?.version !== ${JSON.stringify(BUILD.version)}) {
          failed();
          return;
        }
        clearTimeout(timeout);
        channel.port1.close();
        status.textContent = 'Application assets verified. Reloading…';
        window.location.reload();
      };
      channel.port1.onmessageerror = failed;
      try {
        worker.postMessage({ type: 'OFFLINE_PREPARE' }, [channel.port2]);
      } catch {
        failed();
      }
    });
  </script>
</body>
</html>`, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

async function unavailable(notify = true, navigation = false) {
  if (notify) {
    for (const client of await self.clients.matchAll()) {
      client.postMessage({ type: 'OFFLINE_ASSET_MISSING', version: BUILD.version })
    }
  }
  if (navigation) return navigationRecovery()
  return new Response('Offline application assets are missing. Clear your session, reconnect, and choose Prepare offline.', {
    status: 503,
    headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' },
  })
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (!/^https?:$/.test(url.protocol)) return
  let key = url.href
  if (request.mode === 'navigate') {
    if (url.pathname === BUILD.base || url.pathname === `${BUILD.base}index.html`) {
      key = new URL('index.html', ROOT).href
    }
    if (!ASSETS.has(key)) return
  }
  const fail = (notify = true) => unavailable(notify, request.mode === 'navigate')
  event.respondWith((async () => {
    const client = event.clientId ? await self.clients.get(event.clientId) : undefined
    if (request.mode !== 'navigate' && client?.type === 'window') {
      const path = new URL(client.url).pathname
      if (path !== BUILD.base && path !== `${BUILD.base}index.html`) return fetch(request)
    }
    if (request.method !== 'GET' || url.origin !== self.location.origin) return fail(false)
    const hash = ASSETS.get(key)
    if (!hash) return fail(false)
    const cache = await readyCache()
    if (!cache) return fail()
    const response = await cache.match(key)
    if (!await valid(response, hash)) {
      await cache.delete(MARKER)
      return fail()
    }
    return response
  })().catch(() => fail()))
})
