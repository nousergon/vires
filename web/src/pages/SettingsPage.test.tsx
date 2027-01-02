import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { clickEnabledButton, renderWithProviders, SETTINGS } from '../test/utils'
import SettingsPage from './SettingsPage'
import { api } from '../lib/api'
import { authClient } from '../lib/authClient'
import { enqueue, idbBackend, listPending, type PendingSet } from '../lib/setQueue'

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
})

describe('Log out', () => {
  const SIGNED_OUT = { data: { success: true }, error: null }
  const replace = vi.fn()
  // From the service worker's own settings: under another name there, the answers would stay on the phone.
  const config = readFileSync(resolve(import.meta.dirname, '../../vite.config.ts'), 'utf8')
  const apiCache = config.match(/cacheName: '(.+)'/)?.[1] ?? 'no name found'
  let cacheNames: Set<string>

  beforeEach(() => {
    mockApis()
    replace.mockReset()
    signOut.mockReset().mockResolvedValue(SIGNED_OUT)
    cacheNames = new Set([apiCache, 'the app itself'])
    vi.stubGlobal('location', { replace })
    vi.stubGlobal('caches', { delete: async (name: string) => cacheNames.delete(name) })
    localStorage.setItem('vires.activeSessionId', '10')
    localStorage.setItem('vires.activity.lastBody', '180')
  })
  afterEach(() => {
    onlineManager.setOnline(true)
    vi.unstubAllGlobals()
  })

  it("the next person finds someone's workout on the phone", async () => {
    let answer: (value: typeof SIGNED_OUT) => void = () => {}
    signOut.mockReturnValue(new Promise((done) => (answer = done)))
    renderWithProviders(<SettingsPage />)
    expect(await screen.findByText('brian@example.com')).toBeInTheDocument()
    expect(screen.getByText(/admin/)).toBeInTheDocument()
    const button = await clickEnabledButton('Log out')
    await waitFor(() => expect(button).toBeDisabled())
    expect(localStorage).toHaveLength(2)
    answer(SIGNED_OUT)
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/app/login'))
    expect(localStorage).toHaveLength(0)
    expect([...cacheNames]).toEqual(['the app itself'])
  })

  it.each([
    ['throws', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['gives an error back', async () => ({ data: null, error: { status: 500, statusText: 'no' } })],
  ])("someone believes they are signed out and aren't: it %s", async (_, answer) => {
    onlineManager.setOnline(false)
    signOut.mockImplementationOnce(answer)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You are still signed in. Check the connection and try again.',
    )
    expect(localStorage).toHaveLength(2)
    expect(cacheNames).toContain(apiCache)
    expect(replace).not.toHaveBeenCalled()
    await clickEnabledButton('Log out')
    await waitFor(() => expect(replace).toHaveBeenCalled())
  })

  it('storage that fails keeps the answers of the server on the phone', async () => {
    vi.stubGlobal('localStorage', undefined)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    await waitFor(() => expect(replace).toHaveBeenCalled())
    expect(cacheNames).not.toContain(apiCache)
  })

  it.each([
    ['is missing', undefined],
    ['fails', { delete: () => Promise.reject(new Error('no')) }],
  ])('a cache that %s keeps someone on the page', async (_, caches) => {
    vi.stubGlobal('caches', caches)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    await waitFor(() => expect(replace).toHaveBeenCalled())
    expect(localStorage).toHaveLength(0)
  })

  it('a sign-out removes a set that was not sent', async () => {
    // jsdom has no IndexedDB.
    const stored = new Map<string, PendingSet>()
    vi.spyOn(idbBackend, 'getAll').mockImplementation(async () => [...stored.values()])
    vi.spyOn(idbBackend, 'put').mockImplementation(async (set) => void stored.set(set.clientUuid, set))
    vi.spyOn(idbBackend, 'delete').mockImplementation(async (id) => void stored.delete(id))
    const deleteDatabase = vi.fn()
    vi.stubGlobal('indexedDB', { deleteDatabase })
    const set = { clientUuid: 'a', sessionId: 1, seId: 2, body: { reps: 5, client_uuid: 'a' }, enqueuedAt: 1 }
    await enqueue(set)
    renderWithProviders(<SettingsPage />)
    await clickEnabledButton('Log out')
    await waitFor(() => expect(replace).toHaveBeenCalled())
    expect(await listPending()).toEqual([set])
    expect(deleteDatabase).not.toHaveBeenCalled()
  })
})
