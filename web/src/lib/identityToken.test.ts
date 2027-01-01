import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getIdentityToken, clearIdentityToken } from './identityToken'

vi.mock('./authClient', () => ({ AUTH_URL: 'https://auth.example.com' }))

const header = btoa('{"alg":"EdDSA"}')

function jwtWithExp(exp: number): string {
  return `${header}.${btoa(JSON.stringify({ exp }))}.c2ln`
}

function mockTokenFetch(token: string) {
  const f = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token }) } as Response)
  vi.stubGlobal('fetch', f)
  return f
}

beforeEach(() => {
  clearIdentityToken()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('getIdentityToken', () => {
  it('mints a token from the auth service and caches it until near expiry', async () => {
    const token = jwtWithExp(Math.floor(Date.now() / 1000) + 900)
    const f = mockTokenFetch(token)

    expect(await getIdentityToken()).toBe(token)
    expect(await getIdentityToken()).toBe(token)
    expect(f).toHaveBeenCalledTimes(1)
    expect(f).toHaveBeenCalledWith('https://auth.example.com/api/auth/token', {
      credentials: 'include',
    })
  })

  it('re-mints once the cached token is within the refresh margin', async () => {
    const shortLived = jwtWithExp(Math.floor(Date.now() / 1000) + 90)
    const f = mockTokenFetch(shortLived)
    await getIdentityToken()

    vi.advanceTimersByTime(45_000) // 45s left < 60s margin
    await getIdentityToken()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('returns null and backs off when the service says no', async () => {
    const f = vi.fn().mockResolvedValue({ ok: false, status: 401 } as Response)
    vi.stubGlobal('fetch', f)

    expect(await getIdentityToken()).toBeNull()
    expect(await getIdentityToken()).toBeNull()
    expect(f).toHaveBeenCalledTimes(1) // second call inside the 30s backoff

    vi.advanceTimersByTime(31_000)
    await getIdentityToken()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a 503', async () => ({ ok: false, status: 503 })],
    ['an unreadable token', async () => ({ ok: true, json: async () => ({ token: 'a.b.c' }) })],
    ['a token without an expiry', async () => ({ ok: true, json: async () => ({ token: `${header}.${btoa('{}')}.c2ln` }) })],
    ...['', 'h'].map((bad): [string, () => Promise<unknown>] => [
      `a token with the header "${bad}"`,
      async () => ({ ok: true, json: async () => ({ token: jwtWithExp(4_000_000_000).replace(header, bad) }) }),
    ]),
    ...['', '*'].map((bad): [string, () => Promise<unknown>] => [
      `a token with the signature "${bad}"`,
      async () => ({ ok: true, json: async () => ({ token: jwtWithExp(4_000_000_000).replace('c2ln', bad) }) }),
    ]),
  ])('%s is a failure, and requests at once ask once in 30 seconds', async (_, answer) => {
    const f = vi.fn(answer)
    vi.stubGlobal('fetch', f)
    const askTwice = async () =>
      (await Promise.allSettled([getIdentityToken(), getIdentityToken()])).map((r) => r.status)

    expect(await askTwice()).toEqual(['rejected', 'rejected'])
    expect(await askTwice()).toEqual(['rejected', 'rejected'])
    expect(f).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(31_000)
    await askTwice()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('reads a token whose payload has the letters of base64url', async () => {
    const exp = Math.floor(Date.now() / 1000) + 900
    const payload = btoa(JSON.stringify({ name: '???>>>~~~', exp })).replace(/\+/g, '-').replace(/\//g, '_')
    expect(payload).toMatch(/[-_]/)
    mockTokenFetch(`${header}.${payload}.c2ln`)
    expect(await getIdentityToken()).toBe(`${header}.${payload}.c2ln`)
  })

  it('clearIdentityToken drops both the cache and the backoff', async () => {
    const f = vi.fn().mockResolvedValue({ ok: false, status: 401 } as Response)
    vi.stubGlobal('fetch', f)
    await getIdentityToken()

    clearIdentityToken()
    await getIdentityToken()
    expect(f).toHaveBeenCalledTimes(2)
  })
})
