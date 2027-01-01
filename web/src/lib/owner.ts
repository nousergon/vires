// Whose session this phone has, as far as it knows. Kept, so that it is known without a connection too.

export const OWNER_KEY = 'vires.owner'

/** The `sub` of the last identity token, or `null` when nobody is on record. */
export function owner(): string | null {
  return localStorage.getItem(OWNER_KEY)
}

export function setOwner(id: string): void {
  if (owner() === id) return
  try {
    localStorage.setItem(OWNER_KEY, id)
  } catch {
    // The phone is full. That must not stop the sign-in, and the person before is the wrong one.
    clearOwner()
  }
}

export function clearOwner(): void {
  localStorage.removeItem(OWNER_KEY)
}
