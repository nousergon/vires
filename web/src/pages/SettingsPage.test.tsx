import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { clickEnabledButton, renderWithProviders, SETTINGS } from '../test/utils'
import SettingsPage from './SettingsPage'
import { api } from '../lib/api'
import { authClient } from '../lib/authClient'
import { listPending, remove } from '../lib/setQueue'

vi.mock('../lib/authClient', () => ({
  AUTH_URL: 'https://auth.nousergon.ai',
  authClient: { signOut: vi.fn() },
}))

vi.mock('../lib/setQueue', () => ({ listPending: vi.fn(), remove: vi.fn() }))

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
})

describe('Log out', () => {
  const replace = vi.fn()
  const dropCache = vi.fn()
  const confirm = vi.fn()
  beforeEach(() => {
    vi.resetAllMocks()
    mockApis()
    vi.stubGlobal('location', { replace })
    vi.stubGlobal('caches', { delete: dropCache })
    vi.stubGlobal('confirm', confirm.mockReturnValue(true))
    vi.mocked(listPending).mockResolvedValue([{ clientUuid: 'a' } as never])
    signOut.mockResolvedValue({ data: { success: true }, error: null })
    localStorage.setItem('vires.activeSessionId', '10')
  })
  afterEach(() => {
    onlineManager.setOnline(true)
    document.body.inert = false
    vi.unstubAllGlobals()
  })

  function expectNothingRemoved() {
    expect(remove).not.toHaveBeenCalled()
    expect(localStorage).toHaveLength(1)
    expect(dropCache).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  }

  it("the next person finds someone's workout on the phone", async () => {
    renderWithProviders(<SettingsPage />)
    expect(await screen.findByText('brian@example.com')).toBeInTheDocument()
    expect(screen.getByText(/admin/)).toBeInTheDocument()
    await clickEnabledButton('Log out')
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/app/login'))
    expect(confirm).toHaveBeenCalledWith(
      'Sets that were not sent are only on this phone. Signing out removes them.',
    )
    expect(remove).toHaveBeenCalledWith('a')
    expect(localStorage).toHaveLength(0)
    expect(dropCache).toHaveBeenCalledWith('vires-api')
  })

  it.each([
    ['throws', () => Promise.reject(new Error('no'))],
    ['gives an error back', async () => ({ data: null, error: { status: 500, statusText: 'no' } })],
  ])("someone believes they are signed out and aren't: it %s", async (_, answer) => {
    onlineManager.setOnline(false)
    signOut.mockImplementationOnce(answer as never)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You are still signed in. Check the connection and try again.',
    )
    expectNothingRemoved()
    expect(document.body.inert).toBe(false)
    await clickEnabledButton('Log out')
    await waitFor(() => expect(replace).toHaveBeenCalled())
  })

  it('a set logged during a slow sign-out is removed without asking', async () => {
    vi.mocked(listPending).mockResolvedValue([])
    let answer: (value: unknown) => void = () => {}
    signOut.mockReturnValue(new Promise((resolve) => (answer = resolve)) as never)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    await waitFor(() => expect(signOut).toHaveBeenCalled())
    expect(confirm).not.toHaveBeenCalled()
    expect(document.body.inert).toBe(true)
    answer({ data: { success: true }, error: null })
    await waitFor(() => expect(replace).toHaveBeenCalled())
    expect(document.body.inert).toBe(true)
  })

  it.each([
    ['a set waits', async () => [{ clientUuid: 'a' }]],
    ['the sets cannot be read', () => Promise.reject(new Error('no'))],
  ])('a sign-out throws away unsent sets without asking: %s', async (_, sets) => {
    vi.mocked(listPending).mockImplementation(sets as never)
    confirm.mockReturnValue(false)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText('Log out')).toBeEnabled())
    expect(signOut).not.toHaveBeenCalled()
    expectNothingRemoved()
  })

  it('a browser without storage, or an answer without `error`, keeps someone signed in', async () => {
    vi.mocked(listPending).mockRejectedValue(new Error('no'))
    signOut.mockResolvedValue(undefined as never)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    await waitFor(() => expect(replace).toHaveBeenCalled())
  })
})
