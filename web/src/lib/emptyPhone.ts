import { listPending, remove } from './setQueue'

/** Where the service worker keeps the server's answers. vite.config.ts gives it this name. */
export const API_CACHE = 'vires-api'

/** Removes what the app keeps of a person on this phone. A step that fails, or that the browser doesn't have, doesn't stop the others. */
export async function emptyPhone(): Promise<void> {
  await Promise.allSettled([
    listPending().then((sets) => Promise.allSettled(sets.map(({ clientUuid }) => remove(clientUuid)))),
    // Async, so that a missing `localStorage` or `caches` is a failed step too.
    (async () => localStorage.clear())(),
    (async () => caches.delete(API_CACHE))(),
  ])
}
