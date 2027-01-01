import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, screen, render, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import RequireAuth from './RequireAuth'
import { api, SignedOutError } from '../lib/api'
import { clearIdentityToken } from '../lib/identityToken'
import { owner, setOwner } from '../lib/owner'
import { clickEnabledButton, stubFetch } from '../test/utils'

beforeEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  clearIdentityToken()
})

function LoginPageStub() {
  const location = useLocation()
  return <div>Login page{location.search}</div>
}

function renderGuarded(initialEntry = '/train') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route
            path="/train"
            element={
              <RequireAuth>
                <div>Protected train page</div>
              </RequireAuth>
            }
          />
          <Route path="/login" element={<LoginPageStub />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return qc
}

describe('RequireAuth', () => {
  const answer = async () => Response.json({ email: 'brian@example.com', display_name: null, is_admin: true })

  it.each([
    ['network error', async () => { throw new TypeError('Failed to fetch') }],
    ['503', async () => new Response(null, { status: 503 })],
    ['unreadable JSON', async () => new Response('{')],
    ['incomplete identity', async () => Response.json({})],
  ] as const)('offers another sign-in check after %s', async (_, failure) => {
    stubFetch(failure)
    renderGuarded()
    expect(await screen.findByRole('alert')).toHaveTextContent("Vires can't check your sign-in right now.")

    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    stubFetch(() => pending.then(answer))
    const button = await clickEnabledButton('Try again')
    await waitFor(() => expect(button).toBeDisabled())
    finish()
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it('tries the sign-in service again without waiting for its backoff', async () => {
    stubFetch(async () => new Response(null, { status: 401 }), async () => new Response(null, { status: 503 }))
    renderGuarded()
    await screen.findByRole('alert')
    stubFetch(async (_, init) =>
      new Headers(init?.headers).has('Authorization') ? answer() : new Response(null, { status: 401 }),
    )
    await clickEnabledButton('Try again')
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it('a second failed check forgets whose sets wait on the phone', async () => {
    setOwner('ann')
    const signIn = vi.fn(async () => new Response(null, { status: 503 }))
    stubFetch(async () => new Response(null, { status: 503 }), signIn)
    renderGuarded()
    await clickEnabledButton('Try again')
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(2))
    await screen.findByRole('button', { name: 'Try again' })
    expect(owner()).toBe('ann')
  })

  it('asks /auth/me offline and checks again on reconnect', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    onlineManager.setOnline(false)
    try {
      const calls = stubFetch(answer)
      renderGuarded()
      expect(await screen.findByText('Protected train page')).toBeInTheDocument()
      expect(calls).toHaveBeenCalledWith('/app/api/auth/me', expect.anything())
      window.dispatchEvent(new Event('online'))
      await waitFor(() => expect(calls).toHaveBeenCalledTimes(2))
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('redirects to /login when /auth/me 401s', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new SignedOutError())
    renderGuarded()
    await waitFor(() => expect(screen.getByText('Login page')).toBeInTheDocument())
    expect(screen.queryByText('Protected train page')).not.toBeInTheDocument()
  })

  it('keeps a known person after a failed check but clears them on sign-out', async () => {
    stubFetch(answer)
    const qc = renderGuarded()
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()

    stubFetch(async () => new Response(null, { status: 503 }))
    await act(() => qc.invalidateQueries({ queryKey: ['me'] }))
    expect(screen.getByText('Protected train page')).toBeInTheDocument()

    clearIdentityToken() // as when it runs out
    stubFetch(answer, async () => new Response(null, { status: 401 }))
    await act(() => qc.invalidateQueries({ queryKey: ['me'] }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
    expect(screen.queryByText('Protected train page')).not.toBeInTheDocument()
  })

  it('preserves a failed magic-link verify `?error=` param through the /login redirect', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new SignedOutError())
    renderGuarded('/train?error=INVALID_TOKEN')
    await waitFor(() =>
      expect(screen.getByText('Login page?error=INVALID_TOKEN')).toBeInTheDocument(),
    )
  })
})
