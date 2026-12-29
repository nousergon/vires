import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, render, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import RequireAuth from './RequireAuth'
import { api } from '../lib/api'

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

function LoginPageStub() {
  const location = useLocation()
  return <div>Login page{location.search}</div>
}

function renderGuarded(initialEntry = '/train') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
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
}

describe('RequireAuth', () => {
  it('renders the guarded children once /auth/me resolves authenticated', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue({
      email: 'brian@example.com',
      display_name: null,
      is_admin: true,
    })
    renderGuarded()
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it('redirects to /login when /auth/me 401s', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new Error('401: Not authenticated'))
    renderGuarded()
    await waitFor(() => expect(screen.getByText('Login page')).toBeInTheDocument())
    expect(screen.queryByText('Protected train page')).not.toBeInTheDocument()
  })

  it('sends a signed-in user to the login page when the server or the connection fails', async () => {
    const getMe = vi.spyOn(api, 'getMe').mockRejectedValue(new Error('503: Sign-in is not available right now'))
    renderGuarded()
    const again = await screen.findByText('Try again')
    expect(screen.queryByText('Login page')).not.toBeInTheDocument()
    getMe.mockResolvedValue({ email: 'one@example.com', display_name: null, is_admin: false })
    again.click()
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it('preserves a failed magic-link verify `?error=` param through the /login redirect', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new Error('401: Not authenticated'))
    renderGuarded('/train?error=INVALID_TOKEN')
    await waitFor(() =>
      expect(screen.getByText('Login page?error=INVALID_TOKEN')).toBeInTheDocument(),
    )
  })

  it('shows the last person after logging out, from an answer kept for use without a connection', async () => {
    localStorage.setItem('vires-owner', '')
    vi.spyOn(api, 'getMe').mockResolvedValue({ email: 'one@example.com', display_name: null, is_admin: false })
    renderGuarded()
    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })
})
