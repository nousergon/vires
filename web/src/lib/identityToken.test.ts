import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./authClient', () => ({ AUTH_URL: 'https://auth.example.com' }))

function jwtWithExp(exp: number, sub = 'one'): string {
  return `header.${btoa(JSON.stringify({ exp, sub }))}.sig`
}

function mockTokenFetch(token: string) {
  const f = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token }) } as Response)
  vi.stubGlobal('fetch', f)
  return f
}

let getIdentityToken: () => Promise<string | null>

// Each test starts like a page that was just opened.
beforeEach(async () => {
  localStorage.clear()
  vi.resetModules()
  ;({ getIdentityToken } = await import('./identityToken'))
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

  it('returns null and backs off when the mint fails', async () => {
    const f = vi.fn().mockResolvedValue({ ok: false, status: 401 } as Response)
    vi.stubGlobal('fetch', f)

    expect(await getIdentityToken()).toBeNull()
    expect(await getIdentityToken()).toBeNull()
    expect(f).toHaveBeenCalledTimes(1) // second call inside the 30s backoff

    vi.advanceTimersByTime(31_000)
    await getIdentityToken()
    expect(f).toHaveBeenCalledTimes(2)
  })

  it('the next person gets what the last one left on this phone', async () => {
    const forgotten = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('caches', { delete: forgotten })
    const signIn = async (sub: string) => {
      vi.resetModules()
      mockTokenFetch(jwtWithExp(Math.floor(Date.now() / 1000) + 900, sub))
      await (await import('./identityToken')).getIdentityToken()
    }
    localStorage.setItem('a note', 'from before this version')
    await signIn('one')
    localStorage.setItem('body weight', '80')
    await signIn('one')
    expect(forgotten).not.toHaveBeenCalled()
    expect(localStorage).toHaveLength(3)

    await signIn('two')
    expect(forgotten).toHaveBeenCalledWith('vires-api')
    expect(localStorage.getItem('body weight')).toBeNull()
    expect(localStorage).toHaveLength(1)
  })
})
