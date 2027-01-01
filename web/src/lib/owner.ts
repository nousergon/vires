// Who the sets that wait on this phone belong to: the person who signed in last, also without a connection.
// Only what is stored counts. A copy in memory could differ from it, and from what another tab stored.

export const OWNER_KEY = 'vires.owner'

/** The `sub` of the person's sign-in token, or `null` when nobody is known. */
export function owner(): string | null {
  try {
    return localStorage.getItem(OWNER_KEY)
  } catch {
    return null // The browser allows no storage.
  }
}

/** Never throws, so that the sign-in goes on. */
export function setOwner(id: string): void {
  try {
    localStorage.setItem(OWNER_KEY, id)
  } catch {
    // The phone is full. Nobody is better than the person before.
    clearOwner()
  }
}

export function clearOwner(): void {
  try {
    localStorage.removeItem(OWNER_KEY)
  } catch {
    // Without storage there is no owner either.
  }
}
