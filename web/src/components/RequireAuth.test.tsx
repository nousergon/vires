import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, screen, render, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import RequireAuth from './RequireAuth'
import { api, SignedOutError } from '../lib/api'
import { clearIdentityToken } from '../lib/identityToken'

beforeEach(() => {
  vi.restoreAllMocks()
  clearIdentityToken()
})
afterEach(() => vi.unstubAllGlobals())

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

const person = { email: 'brian@example.com', display_name: null, is_admin: true }
const token = `${btoa('{"alg":"EdDSA"}')}.${btoa(JSON.stringify({ exp: 4_000_000_000 }))}.c2ln`
const tokenAnswer = () => Response.json({ token })

/** Answers like the sign-in service and the server, which knows only `token`. */
function stubServices(service: () => Response, server?: () => Response) {
  const answers = { service, server }
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.startsWith('/app/api')) return answers.service()
    if (answers.server) return answers.server()
    return new Headers(init?.headers).get('Authorization') === `Bearer ${token}`
      ? Response.json(person)
      : Response.json({ detail: 'Not authenticated' }, { status: 401 })
  })
  vi.stubGlobal('fetch', f)
  return { f, answers }
}

describe('RequireAuth', () => {
  it('renders the guarded children once /auth/me resolves authenticated', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue(person)
    renderGuarded()
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it('redirects to /login when /auth/me 401s', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new SignedOutError('401: Not authenticated'))
    renderGuarded()
    await waitFor(() => expect(screen.getByText('Login page')).toBeInTheDocument())
    expect(screen.queryByText('Protected train page')).not.toBeInTheDocument()
  })

  it('preserves a failed magic-link verify `?error=` param through the /login redirect', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new SignedOutError('401: Not authenticated'))
    renderGuarded('/train?error=INVALID_TOKEN')
    await waitFor(() =>
      expect(screen.getByText('Login page?error=INVALID_TOKEN')).toBeInTheDocument(),
    )
  })

  it.each<[string, () => Response]>([
    ['a 503', () => new Response('', { status: 503 })],
    ['a network error', () => { throw new TypeError('Failed to fetch') }],
    ['an unreadable token', () => Response.json({ token: 'a.b.c' })],
  ])('%s of the sign-in service shows "Try again", which asks at once', async (_, service) => {
    const { answers } = stubServices(service)
    renderGuarded()
    const again = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByText("Vires can't check your sign-in right now.")).toBeInTheDocument()
    expect(screen.queryByText('Login page')).not.toBeInTheDocument()

    answers.service = tokenAnswer
    fireEvent.click(again)
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it.each<[string, () => Response, (() => Response)?]>([
    ['a clear no of the service', () => new Response('', { status: 401 })],
    ['a clear no while the server answers 503', () => new Response('', { status: 401 }), () => new Response('', { status: 503 })],
    ['a clear no while the server is not reached', () => new Response('', { status: 401 }), () => { throw new TypeError('Failed to fetch') }],
    ['a 401 to a token', tokenAnswer, () => new Response('{}', { status: 401 })],
  ])('%s leads someone known before to the sign-in page', async (_, service, server) => {
    const { answers } = stubServices(tokenAnswer)
    const qc = renderGuarded()
    await screen.findByText('Protected train page')

    clearIdentityToken()
    Object.assign(answers, { service, server })
    await act(() => qc.refetchQueries({ queryKey: ['me'] }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })

  it('a development server that lets everyone in still opens without the sign-in service', async () => {
    stubServices(() => new Response('', { status: 401 }), () => Response.json(person))
    renderGuarded()
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it('a failure keeps someone known before', async () => {
    const { answers } = stubServices(tokenAnswer)
    const qc = renderGuarded()
    await screen.findByText('Protected train page')

    answers.server = () => new Response('', { status: 503 })
    await act(() => qc.refetchQueries({ queryKey: ['me'] }))
    expect(qc.getQueryState(['me'])?.status).toBe('error')
    expect(screen.getByText('Protected train page')).toBeInTheDocument()
  })

  it('offline, /auth/me is still asked', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const { f } = stubServices(() => { throw new TypeError('Failed to fetch') })
    onlineManager.setOnline(false) // what React Query does at the browser's `offline` event
    try {
      renderGuarded()
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
      expect(f).toHaveBeenCalledWith('/app/api/auth/me', expect.anything())
    } finally {
      onlineManager.setOnline(true)
    }
  })
})
