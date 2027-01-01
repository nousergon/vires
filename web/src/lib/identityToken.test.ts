import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { signInToken } from '../test/utils'
import { getIdentityToken, clearIdentityToken } from './identityToken'
import { owner } from './owner'

vi.mock('./authClient', () => ({ AUTH_URL: 'https://auth.example.com' }))

/** The answer comes only after longer than the backoff, which must start at its end. */
function slowly(answer: () => Promise<Response>) {
  return vi.fn(() => {
    vi.advanceTimersByTime(31_000)
    return answer()
  })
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
    const token = signInToken(Math.floor(Date.now() / 1000) + 900)
    const f = mockTokenFetch(token)

    expect(await getIdentityToken()).toBe(token)
    expect(await getIdentityToken()).toBe(token)
    expect(f).toHaveBeenCalledTimes(1)
    expect(f).toHaveBeenCalledWith('https://auth.example.com/api/auth/token', {
      credentials: 'include',
      signal: expect.anything(),
    })
    expect(owner()).toBe('ann')
  })

  it('two requests at once, of which the older answers last and brings back the person before', async () => {
    const token = signInToken()
    const f = mockTokenFetch(token)
    expect(await Promise.all([getIdentityToken(), getIdentityToken()])).toEqual([token, token])
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('re-mints once the cached token is within the refresh margin', async () => {
    const shortLived = signInToken(Math.floor(Date.now() / 1000) + 90)
    const f = mockTokenFetch(shortLived)
    await getIdentityToken()

    vi.advanceTimersByTime(45_000) // 45s left < 60s margin
    await getIdentityToken()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('returns null and backs off when the service says no', async () => {
    const f = slowly(async () => new Response(null, { status: 401 }))
    vi.stubGlobal('fetch', f)

    expect(await getIdentityToken()).toBeNull()
    expect(await getIdentityToken()).toBeNull()
    expect(f).toHaveBeenCalledTimes(1) // second call inside the 30s backoff

    vi.advanceTimersByTime(31_000)
    await getIdentityToken()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a 503', async () => new Response(null, { status: 503 })],
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['an answer without a token', async () => Response.json({})],
    ['a token that is no JWT', async () => Response.json({ token: 'x' })],
    ['a token whose expiry is no number', async () => Response.json({ token: signInToken('soon') })],
    ['a token without a person', async () => Response.json({ token: signInToken(undefined, null) })],
  ])('takes %s for a no', async (_, answer) => {
    localStorage.setItem('vires.owner', 'ann')
    const f = slowly(answer)
    vi.stubGlobal('fetch', f)

    await expect(getIdentityToken()).rejects.toThrow('no usable answer')
    await expect(getIdentityToken()).rejects.toThrow('no usable answer')
    expect(f).toHaveBeenCalledTimes(1) // second call inside the 30s backoff
    expect(owner()).toBe('ann')

    vi.advanceTimersByTime(31_000)
    f.mockResolvedValue({ ok: false, status: 401 } as Response)
    expect(await getIdentityToken()).toBeNull()
    expect(owner()).toBeNull()
  })

  it('clearIdentityToken drops both the cache and the backoff', async () => {
    const f = vi.fn().mockResolvedValue({ ok: false, status: 401 } as Response)
    vi.stubGlobal('fetch', f)
    await getIdentityToken()

    clearIdentityToken()
    await getIdentityToken()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['a token', async () => Response.json({ token: signInToken() })],
    ['a no', async () => new Response(null, { status: 401 })],
    ['a failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('%s that arrives late undoes a sign-out, or the sign-in after it', async (_, answer) => {
    for (const next of [null, signInToken(undefined, 'bob')]) {
      let arrive = () => {}
      vi.stubGlobal('fetch', () => new Promise<void>((resolve) => { arrive = resolve }).then(answer))
      const late = expect(getIdentityToken()).rejects.toThrow('no usable answer')
      clearIdentityToken()
      const f = mockTokenFetch(next ?? '')
      if (next) await getIdentityToken()
      arrive()
      await late
      expect(owner()).toBe(next && 'bob')
      if (next) expect(await getIdentityToken()).toBe(next)
      else await expect(getIdentityToken()).rejects.toThrow() // asks again: no token was kept
      expect(f).toHaveBeenCalledTimes(1)
      clearIdentityToken()
    }
  })

  it('a sign-out while the answer is being read is undone', async () => {
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      json: async () => {
        clearIdentityToken()
        return { token: signInToken() }
      },
    }))
    await expect(getIdentityToken()).rejects.toThrow('no usable answer')
    expect(owner()).toBeNull()
  })
})
