import { afterEach, expect, it, vi } from 'vitest'
import { owner, setOwner } from './owner'

afterEach(() => vi.restoreAllMocks())

it('a full phone stops the sign-in, or keeps the person before as the owner', () => {
  setOwner('ann')
  expect(owner()).toBe('ann')
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  setOwner('bob')
  expect(owner()).toBeNull()
})

it('a browser that allows no storage stops the sign-in', () => {
  const refuse = () => {
    throw new DOMException('denied', 'SecurityError')
  }
  for (const method of ['getItem', 'setItem', 'removeItem'] as const)
    vi.spyOn(localStorage, method).mockImplementation(refuse)
  setOwner('ann')
  expect(owner()).toBeNull()
})
