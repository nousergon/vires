import { afterEach, expect, it, vi } from 'vitest'
import { clearOwner, owner, setOwner } from './owner'

afterEach(() => vi.restoreAllMocks())

it('the phone forgets whose it is, or keeps the person before', () => {
  expect(owner()).toBeNull()
  setOwner('ann')
  setOwner('bob')
  expect(owner()).toBe('bob')
  expect(localStorage.getItem('vires.owner')).toBe('bob')
  clearOwner()
  expect(owner()).toBeNull()
})

it("a full phone stops the sign-in, stays with the person before, or stores sets as anyone's", () => {
  setOwner('ann')
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  setOwner('ann')
  expect(owner()).toBe('ann')
  setOwner('bob')
  expect(owner()).toBe('bob')
  expect(localStorage.getItem('vires.owner')).toBeNull() // the other tabs load again
  clearOwner()
  expect(owner()).toBeNull()
})
