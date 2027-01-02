import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import * as identityToken from '../lib/identityToken'
import { renderWithProviders, SETTINGS } from '../test/utils'
import SettingsPage from './SettingsPage'
import { api } from '../lib/api'
import { authClient } from '../lib/authClient'

vi.mock('../lib/authClient', () => ({
  AUTH_URL: 'https://auth.nousergon.ai',
  authClient: { signOut: vi.fn() },
}))

const signOut = vi.mocked(authClient.signOut)

beforeEach(() => vi.restoreAllMocks())

// Distinct rest value so the test can wait for settings to load (the page
// re-syncs its draft from the loaded settings, which would clobber an edit made
// before the load completes).
const LOADED = { ...SETTINGS, default_rest_seconds: 111 }

function mockApis() {
  vi.spyOn(api, 'getSettings').mockResolvedValue(LOADED)
  vi.spyOn(api, 'getMe').mockResolvedValue({
    email: 'brian@example.com',
    display_name: null,
    is_admin: true,
  })
}

describe('SettingsPage', () => {
  it('changes the weight unit and saves', async () => {
    mockApis()
    const update = vi.spyOn(api, 'updateSettings').mockResolvedValue({ ...LOADED, weight_unit: 'kg' })
    renderWithProviders(<SettingsPage />)
    await screen.findByDisplayValue('111') // settings loaded
    fireEvent.click(screen.getByText('KG'))
    fireEvent.click(screen.getByText('Save settings'))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][0]).toMatchObject({ weight_unit: 'kg' })
  })

  it('toggles a timer alert preference', async () => {
    mockApis()
    const update = vi.spyOn(api, 'updateSettings').mockResolvedValue(LOADED)
    renderWithProviders(<SettingsPage />)
    await screen.findByDisplayValue('111') // settings loaded
    expect(screen.getByText('Timer alerts')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Vibration')) // was on -> off
    fireEvent.click(screen.getByText('Save settings'))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][0]).toMatchObject({ timer_vibration: false })
  })

  it.each([true, false])("saving the settings turns someone's stored choice off (%s)", async (stored) => {
    mockApis()
    const loaded = { ...LOADED, timer_notification: stored }
    vi.spyOn(api, 'getSettings').mockResolvedValue(loaded)
    const update = vi.spyOn(api, 'updateSettings').mockResolvedValue(loaded)
    renderWithProviders(<SettingsPage />)
    await screen.findByDisplayValue('111') // settings loaded
    expect(screen.queryByText('Notification')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Sound')) // was on -> off
    fireEvent.click(screen.getByText('Save settings'))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][0]).toEqual({ ...loaded, timer_sound: false })
  })

  it('sets preferred training days and saves', async () => {
    mockApis()
    const update = vi.spyOn(api, 'updateSettings').mockResolvedValue(LOADED)
    renderWithProviders(<SettingsPage />)
    await screen.findByDisplayValue('111') // settings loaded
    expect(screen.getByText('Training schedule')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('monday'))
    fireEvent.click(screen.getByLabelText('thursday'))
    fireEvent.click(screen.getByText('Save settings'))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][0]).toMatchObject({
      preferred_weekdays: ['monday', 'thursday'],
    })
  })

  it('toggling a selected day off removes it', async () => {
    mockApis()
    const update = vi.spyOn(api, 'updateSettings').mockResolvedValue(LOADED)
    renderWithProviders(<SettingsPage />)
    await screen.findByDisplayValue('111')
    fireEvent.click(screen.getByLabelText('monday'))
    fireEvent.click(screen.getByLabelText('monday')) // toggle back off
    fireEvent.click(screen.getByText('Save settings'))
    await waitFor(() => expect(update).toHaveBeenCalled())
    expect(update.mock.calls[0][0]).toMatchObject({ preferred_weekdays: [] })
  })

  it('reports an unsaved change and keeps it for retry', async () => {
    mockApis()
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let reject!: (error: Error) => void
    vi.spyOn(api, 'updateSettings').mockReturnValue(new Promise((_, fail) => { reject = fail }))
    renderWithProviders(<SettingsPage />)
    const rest = await screen.findByDisplayValue('111')
    fireEvent.change(rest, { target: { value: '120' } })
    const save = screen.getByText('Save settings')
    fireEvent.click(save)
    await waitFor(() => expect(save).toBeDisabled())
    reject(new Error('offline'))
    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining("Couldn't save the settings")))
    await waitFor(() => expect(save).toBeEnabled())
    expect(rest).toHaveValue(120)
  })

  function renderAccount() {
    mockApis()
    const clear = vi.spyOn(identityToken, 'clearIdentityToken')
    renderWithProviders(
      <Routes>
        <Route path="/" element={<SettingsPage />} />
        <Route path="/login" element={<p>Sign in</p>} />
      </Routes>,
    )
    return clear
  }

  it.each(['throws', 'returns an error'])('keeps the session visible when signOut %s', async (failure) => {
    let finish!: () => void
    signOut.mockImplementation(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      if (failure === 'throws') throw new Error('offline')
      return { data: null, error: { status: 500, statusText: 'Server error' } }
    })
    const clear = renderAccount()
    const logout = await screen.findByText('Log out')
    fireEvent.click(logout)
    await waitFor(() => expect(logout).toBeDisabled())
    finish()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You are still signed in. Check the connection and try again.',
    )
    expect(clear).not.toHaveBeenCalled()
    expect(screen.getByText('Log out')).toBeEnabled()
  })

  it('shows the logged-in account and logs out', async () => {
    signOut.mockResolvedValue(undefined as never)
    const clear = renderAccount()
    expect(await screen.findByText('brian@example.com')).toBeInTheDocument()
    expect(screen.getByText(/admin/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('Log out'))
    expect(await screen.findByText('Sign in')).toBeInTheDocument()
    expect(clear).toHaveBeenCalledOnce()
  })
})
