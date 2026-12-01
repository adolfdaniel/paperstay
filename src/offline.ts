declare const __OFFLINE_VERSION__: string

type OfflineReply = { version: string; ready: boolean }
type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> }
export type Offline = { beforeJob(): Promise<void>; refresh(): void }
export class OfflineError extends Error {}

const RECOVER = 'Offline assets are missing or incomplete. Clear your session, reconnect, then choose Prepare offline.'

function query(worker: ServiceWorker, type = 'OFFLINE_STATUS'): Promise<OfflineReply> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel()
    const timeout = window.setTimeout(() => {
      channel.port1.close()
      reject(new Error(RECOVER))
    }, type === 'OFFLINE_PREPARE' ? 600_000 : 60_000)
    channel.port1.onmessage = (event: MessageEvent<OfflineReply>) => {
      window.clearTimeout(timeout)
      channel.port1.close()
      resolve(event.data)
    }
    try {
      worker.postMessage({ type }, [channel.port2])
    } catch (error) {
      window.clearTimeout(timeout)
      channel.port1.close()
      reject(error)
    }
  })
}

function installed(worker: ServiceWorker): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (worker.state === 'installed' || worker.state === 'activated') {
        cleanup()
        resolve()
      } else if (worker.state === 'redundant') {
        cleanup()
        reject(new Error(RECOVER))
      }
    }
    const timeout = window.setTimeout(() => {
      cleanup()
      reject(new Error(RECOVER))
    }, 600_000)
    const cleanup = () => {
      window.clearTimeout(timeout)
      worker.removeEventListener('statechange', check)
    }
    worker.addEventListener('statechange', check)
    check()
  })
}

export async function initOffline(host: HTMLElement, isSessionActive: () => boolean): Promise<Offline> {
  const status = document.createElement('p')
  status.id = 'offline-status'
  status.setAttribute('role', 'status')
  const button = document.createElement('button')
  button.id = 'offline-prepare'
  button.type = 'button'
  button.textContent = 'Prepare offline'
  const install = document.createElement('button')
  install.id = 'install-app'
  install.type = 'button'
  install.textContent = 'Install app'
  install.hidden = true
  const installHint = document.createElement('p')
  installHint.className = 'note'
  installHint.textContent = 'After offline preparation, install from your browser menu. Safari: Add to Dock or Add to Home Screen.'
  host.replaceChildren(status, button, install, installHint)
  const supported = import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext
  let registration: ServiceWorkerRegistration | undefined
  let busy = false
  let prepared = false
  let installEvent: InstallEvent | undefined
  const scope = new URL(import.meta.env.BASE_URL, location.origin).href
  const workerPath = `${import.meta.env.BASE_URL}sw.js`
  const owned = (worker: ServiceWorker | null | undefined) =>
    worker && new URL(worker.scriptURL).origin === location.origin && new URL(worker.scriptURL).pathname === workerPath
      ? worker : undefined
  async function findRegistration() {
    const found = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
    return found?.scope === scope && [found.active, found.waiting, found.installing].some(owned) ? found : undefined
  }

  function refresh() {
    button.disabled = !supported || busy || isSessionActive()
    button.title = isSessionActive() ? 'Clear your session before preparing or updating offline assets.' : ''
    install.disabled = !prepared || busy || isSessionActive()
  }

  function show(reply: OfflineReply, controlled: boolean) {
    prepared = reply.ready && reply.version === __OFFLINE_VERSION__
    if (reply.version !== __OFFLINE_VERSION__) {
      status.textContent = 'Another application version is installed. Close all Paperstay tabs, then reopen to use the update.'
    } else if (prepared) {
      status.textContent = controlled
        ? 'Ready offline. Application assets only; documents stay in memory.'
        : 'Ready offline. Reload this page before going offline to enable offline navigation.'
    } else status.textContent = RECOVER
  }

  async function verify(): Promise<void> {
    const controller = owned(navigator.serviceWorker.controller)
    const worker = controller ?? owned(registration?.active)
    if (!worker) {
      prepared = false
      status.textContent = RECOVER
      return
    }
    show(await query(worker), Boolean(controller))
  }

  if (!supported) {
    status.textContent = 'Offline installation requires a production build on HTTPS or localhost.'
    refresh()
    return { beforeJob: async () => {}, refresh }
  }

  // These lookups are local; browsers may independently check/update registered workers.
  try {
    registration = await findRegistration()
    if (owned(navigator.serviceWorker.controller) || owned(registration?.active)) await verify()
    else status.textContent = 'Not prepared offline. Prepare offline while connected, before adding files.'
  } catch {
    status.textContent = RECOVER
  }

  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'OFFLINE_ASSET_MISSING') {
      prepared = false
      status.textContent = RECOVER
      refresh()
    }
  })
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    installEvent = event as InstallEvent
    install.hidden = false
    refresh()
  })
  window.addEventListener('appinstalled', () => {
    installEvent = undefined
    install.hidden = true
    installHint.textContent = 'App installed. Documents and results still stay in memory.'
  })
  install.addEventListener('click', () => {
    if (!installEvent || !prepared || busy || isSessionActive()) return
    const request = installEvent
    installEvent = undefined
    install.hidden = true
    void (async () => {
      try {
        await request.prompt()
        const choice = await request.userChoice
        installHint.textContent = choice.outcome === 'accepted'
          ? 'Installation requested. You can also launch this app from your browser or app menu.'
          : 'Installation dismissed. You can install later from your browser menu.'
      } catch {
        installHint.textContent = 'Use your browser menu to install the prepared app.'
      }
    })()
  })
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // Never reload or perform an update check in response to a controller change.
    void verify().catch(() => {
      prepared = false
      status.textContent = RECOVER
    })
  })

  button.addEventListener('click', () => {
    if (busy || isSessionActive()) return
    busy = true
    status.textContent = 'Downloading and verifying application assets. Keep this page open...'
    refresh()
    void (async () => {
      try {
        registration = await findRegistration()
        if (registration) await registration.update()
        else registration = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, {
          scope: import.meta.env.BASE_URL, updateViaCache: 'none',
        })
        const candidate = registration.installing ?? registration.waiting ?? registration.active
        if (!candidate) throw new Error(RECOVER)
        await installed(candidate)
        const reply = await query(candidate, 'OFFLINE_PREPARE')
        show(reply, navigator.serviceWorker.controller === candidate)
        if (!reply.ready) throw new Error(RECOVER)
        if (navigator.serviceWorker.controller && navigator.serviceWorker.controller !== candidate) {
          status.textContent = 'Update prepared. Close all Paperstay tabs, then reopen. Your current session will not be reloaded.'
        }
      } catch {
        try {
          await verify()
          if (prepared) status.textContent = 'Update failed. The current application is still ready offline. Reconnect and retry between sessions.'
        } catch {
          prepared = false
          status.textContent = RECOVER
        }
      } finally {
        busy = false
        refresh()
      }
    })()
  })
  refresh()

  return {
    async beforeJob() {
      if (busy) throw new OfflineError('Wait for offline preparation to finish before adding files or running a job.')
      // Unprepared online sessions use already-loaded engines without creating caches.
      if (!owned(navigator.serviceWorker.controller) && !owned(registration?.active)) return
      try {
        await verify()
      } catch {
        prepared = false
        status.textContent = RECOVER
      }
      if (!prepared) throw new OfflineError(status.textContent ?? RECOVER)
    },
    refresh,
  }
}
