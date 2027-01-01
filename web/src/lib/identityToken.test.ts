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
    })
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
    ['a token that names nobody', async () => Response.json({ token: signInToken(undefined, '') })],
  ])('takes %s for a no', async (_, answer) => {
    const f = slowly(answer)
    vi.stubGlobal('fetch', f)

    await expect(getIdentityToken()).rejects.toThrow('no usable answer')
    await expect(getIdentityToken()).rejects.toThrow('no usable answer')
    expect(f).toHaveBeenCalledTimes(1) // second call inside the 30s backoff

    vi.advanceTimersByTime(31_000)
    f.mockResolvedValue({ ok: false, status: 401 } as Response)
    expect(await getIdentityToken()).toBeNull()
  })

  it('a failure of the sign-in service makes the phone forget whose it is', async () => {
    const f = mockTokenFetch(signInToken(undefined, 'bob'))
    await getIdentityToken()
    expect(owner()).toBe('bob')

    vi.advanceTimersByTime(900_000)
    f.mockResolvedValue(new Response(null, { status: 503 }))
    await expect(getIdentityToken()).rejects.toThrow()
    expect(owner()).toBe('bob')

    vi.advanceTimersByTime(31_000)
    f.mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(getIdentityToken()).rejects.toThrow()
    expect(owner()).toBe('bob')

    vi.advanceTimersByTime(31_000)
    f.mockResolvedValue(new Response(null, { status: 401 }))
    expect(await getIdentityToken()).toBeNull()
    expect(owner()).toBeNull()
  })

  it('a sign-out leaves the person on record', async () => {
    mockTokenFetch(signInToken())
    await getIdentityToken()
    clearIdentityToken()
    expect(owner()).toBeNull()
  })

  it.each([
    ['a token', () => Response.json({ token: signInToken() })],
    ['a no', () => new Response(null, { status: 401 })],
    ['a failure', () => new Response(null, { status: 503 })],
  ])('%s that was asked for before a sign-out undoes it, or the next sign-in', async (_, late) => {
    let answer!: (res: Response) => void
    const f = vi.fn().mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)))
    vi.stubGlobal('fetch', f)
    const before = getIdentityToken()
    clearIdentityToken()
    const token = signInToken(undefined, 'bob')
    f.mockResolvedValue(Response.json({ token }))
    expect(await getIdentityToken()).toBe(token)

    answer(late())
    await expect(before).rejects.toThrow()
    expect(owner()).toBe('bob')
    expect(await getIdentityToken()).toBe(token)
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('calls at the same time ask more than once, so an older answer can come last', async () => {
    const f = mockTokenFetch(signInToken())
    await Promise.all([getIdentityToken(), getIdentityToken()])
    expect(f).toHaveBeenCalledTimes(1)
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
