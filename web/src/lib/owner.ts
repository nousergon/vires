// Whose session this phone has, as far as it knows. Kept, so that it is known without a connection too.

export const OWNER_KEY = 'vires.owner'

// The owner that a full phone couldn't keep. This page still knows them, or their sets would be stored as anyone's.
let unsaved: string | null = null

/** The `sub` of the last identity token, or `null` when nobody is on record. */
export function owner(): string | null {
  return unsaved ?? localStorage.getItem(OWNER_KEY)
}

export function setOwner(id: string): void {
  if (owner() === id) return
  try {
    localStorage.setItem(OWNER_KEY, id)
    unsaved = null
  } catch {
    // The phone is full. That must not stop the sign-in, and the person before is the wrong one.
    clearOwner()
    unsaved = id
  }
}

export function clearOwner(): void {
  unsaved = null
  localStorage.removeItem(OWNER_KEY)
}
