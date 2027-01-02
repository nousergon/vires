import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithProviders, SETTINGS } from '../test/utils'
import SettingsPage from './SettingsPage'
import { ACTIVE_KEY } from './WorkoutPage'
import { api } from '../lib/api'
import { authClient } from '../lib/authClient'

vi.mock('../lib/authClient', () => ({
  AUTH_URL: 'https://auth.nousergon.ai',
  authClient: { signOut: vi.fn() },
}))

const signOut = vi.mocked(authClient.signOut)

beforeEach(() => vi.restoreAllMocks())
afterEach(() => vi.unstubAllGlobals())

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
    localStorage.setItem(ACTIVE_KEY, '10')
    const deleteCache = vi.fn<CacheStorage['delete']>()
    const replace = vi.fn()
    vi.stubGlobal('caches', { delete: deleteCache })
    vi.stubGlobal('location', { replace })
    renderWithProviders(<SettingsPage />)
    return { deleteCache, replace }
  }

  it.each(['throws', 'returns an error', 'returns no data'])('keeps the session visible when signOut %s', async (failure) => {
    let finish!: () => void
    signOut.mockImplementation(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      if (failure === 'throws') throw new Error('offline')
      if (failure === 'returns no data') return { data: null, error: null } as never
      return { data: null, error: { status: 500, statusText: 'Server error' } }
    })
    const { deleteCache, replace } = renderAccount()
    const logout = await screen.findByText('Log out')
    fireEvent.click(logout)
    await waitFor(() => expect(logout).toBeDisabled())
    finish()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You are still signed in. Check the connection and try again.',
    )
    expect(localStorage.getItem(ACTIVE_KEY)).toBe('10')
    expect(deleteCache).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    expect(screen.getByText('Log out')).toBeEnabled()
  })

  it.each(['neither', 'localStorage', 'caches'])('cleans up and reloads login when %s fails', async (failure) => {
    signOut.mockResolvedValue({ data: { success: true }, error: null })
    const { deleteCache, replace } = renderAccount()
    expect(await screen.findByText('brian@example.com')).toBeInTheDocument()
    expect(screen.getByText(/admin/)).toBeInTheDocument()
    if (failure === 'localStorage') {
      vi.spyOn(localStorage, 'clear').mockImplementationOnce(() => { throw new DOMException('Blocked', 'SecurityError') })
    }
    let finish!: () => void
    deleteCache.mockImplementation(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      if (failure === 'caches') throw new DOMException('Blocked', 'SecurityError')
      return true
    })
    fireEvent.click(screen.getByText('Log out'))
    await waitFor(() => expect(deleteCache).toHaveBeenCalledWith('vires-api'))
    expect(localStorage.length).toBe(failure === 'localStorage' ? 1 : 0)
    expect(replace).not.toHaveBeenCalled()
    finish()
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/app/login'))
  })
})
