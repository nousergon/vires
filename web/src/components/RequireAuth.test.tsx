import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, render, waitFor } from '@testing-library/react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import RequireAuth from './RequireAuth'
import { api } from '../lib/api'
import { queryClient } from '../lib/queryClient'

beforeEach(() => vi.restoreAllMocks())

function LoginPageStub() {
  const location = useLocation()
  return <div>Login page{location.search}</div>
}

function renderGuarded(
  initialEntry = '/train',
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }),
) {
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

  it('a failure of the server or the connection leads to the login page', async () => {
    const getMe = vi.spyOn(api, 'getMe').mockRejectedValue(new Error('503: Down'))
    renderGuarded()
    const again = await screen.findByText('Try again')
    expect(screen.queryByText('Login page')).not.toBeInTheDocument()
    getMe.mockResolvedValue({ email: 'one@example.com', display_name: null, is_admin: false })
    again.click()
    expect(await screen.findByText('Protected train page')).toBeInTheDocument()
  })

  it('without a connection, the app never asks for the kept answer', async () => {
    vi.spyOn(api, 'getMe').mockResolvedValue({ email: 'one@example.com', display_name: null, is_admin: false })
    onlineManager.setOnline(false)
    try {
      renderGuarded('/train', queryClient)
      expect(await screen.findByText('Protected train page')).toBeInTheDocument()
    } finally {
      onlineManager.setOnline(true)
      queryClient.clear()
    }
  })

  it('an ended session still shows the pages', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const getMe = vi.spyOn(api, 'getMe')
    getMe.mockResolvedValue({ email: 'one@example.com', display_name: null, is_admin: false })
    renderGuarded('/train', qc)
    await screen.findByText('Protected train page')
    getMe.mockRejectedValue(new Error('401: Not authenticated'))
    await qc.refetchQueries({ queryKey: ['me'] })
    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })

  it('preserves a failed magic-link verify `?error=` param through the /login redirect', async () => {
    vi.spyOn(api, 'getMe').mockRejectedValue(new Error('401: Not authenticated'))
    renderGuarded('/train?error=INVALID_TOKEN')
    await waitFor(() =>
      expect(screen.getByText('Login page?error=INVALID_TOKEN')).toBeInTheDocument(),
    )
  })
})
