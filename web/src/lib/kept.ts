import { API_CACHE } from './apiCache'
import { clearQueue } from './setQueue'

/** Whose data this phone keeps: a sign-in id, or empty after logging out. Without it, from before 2027, it is unknown. */
const OWNER = 'vires-owner'

export const isLoggedOut = () => localStorage.getItem(OWNER) === ''

/** Called with every new sign-in token, so before anything is asked for with it. True if another person's data went. */
export async function keepFor(owner: string): Promise<boolean> {
  const last = localStorage.getItem(OWNER)
  const other = last !== null && last !== owner
  if (other) await forget()
  localStorage.setItem(OWNER, owner)
  return other && last !== ''
}

/** Deletes the waiting sets, the answers kept for use without a connection, the open workout and the last entries. */
export async function forget(): Promise<void> {
  localStorage.clear()
  localStorage.setItem(OWNER, '')
  if (globalThis.indexedDB) await clearQueue()
  await globalThis.caches?.delete(API_CACHE)
}
