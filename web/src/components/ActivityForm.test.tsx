import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import { renderWithProviders, SETTINGS, makeSession, makeActivityDetail } from '../test/utils'
import { api, type ActivityTemplate } from '../lib/api'
import ActivityForm from './ActivityForm'

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS) // weight_unit: 'lb'
})

const TEMPLATES: ActivityTemplate[] = [
  { key: 'walk', label: 'Walk', regions: 'legs', intensity: 'light', route_capable: true },
  { key: 'hike', label: 'Hike', regions: 'legs', intensity: 'moderate', route_capable: true },
  {
    key: 'climbing_indoor_toprope',
    label: 'Indoor top-rope',
    regions: 'upper',
    intensity: 'moderate',
    route_capable: false,
  },
  { key: 'swimming', label: 'Swimming', regions: 'full', intensity: 'moderate', route_capable: false },
]

function activityResult(name: string, over: Partial<ReturnType<typeof makeActivityDetail>> = {}) {
  return makeSession({
    id: 1,
    session_type: 'activity',
    name,
    exercises: [],
    activity: makeActivityDetail(over),
  })
}

describe('ActivityForm', () => {
  it('picking a non-route-capable template prefills name/regions/intensity, no route/pack UI', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    const log = vi.spyOn(api, 'logActivity').mockResolvedValue(activityResult('Indoor top-rope'))
    renderWithProviders(<ActivityForm open onClose={() => {}} />)

    fireEvent.change(await screen.findByLabelText(/Activity/), { target: { value: 'climbing_indoor_toprope' } })
    expect((screen.getByPlaceholderText('e.g. Ultimate frisbee') as HTMLInputElement).value).toBe(
      'Indoor top-rope',
    )
    expect(screen.queryByLabelText(/Distance/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Pack weight/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Log activity'))

    await waitFor(() => expect(log).toHaveBeenCalledTimes(1))
    expect(log.mock.calls[0][0]).toMatchObject({
      name: 'Indoor top-rope',
      template_key: 'climbing_indoor_toprope',
      regions: 'upper',
      intensity: 'moderate',
    })
    expect(log.mock.calls[0][0].pack_weight).toBeUndefined()
    expect(await screen.findByText('Indoor top-rope logged.')).toBeInTheDocument()
  })

  it('logs a custom freeform activity with manually chosen regions/intensity', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    const log = vi.spyOn(api, 'logActivity').mockResolvedValue(activityResult('Ultimate frisbee'))
    renderWithProviders(<ActivityForm open onClose={() => {}} />)

    await screen.findByText('Custom') // templates loaded
    fireEvent.change(screen.getByPlaceholderText('e.g. Ultimate frisbee'), {
      target: { value: 'Ultimate frisbee' },
    })
    fireEvent.click(screen.getByText('Legs'))
    fireEvent.click(screen.getByText('Hard'))
    fireEvent.click(screen.getByText('Log activity'))

    await waitFor(() => expect(log).toHaveBeenCalledTimes(1))
    expect(log.mock.calls[0][0]).toMatchObject({
      name: 'Ultimate frisbee',
      template_key: 'custom',
      regions: 'legs',
      intensity: 'hard',
    })
  })

  it('disables submit until a name is entered', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    renderWithProviders(<ActivityForm open onClose={() => {}} />)
    await screen.findByText('Custom')
    expect(screen.getByText('Log activity')).toBeDisabled()
    fireEvent.change(screen.getByPlaceholderText('e.g. Ultimate frisbee'), {
      target: { value: 'Something' },
    })
    expect(screen.getByText('Log activity')).not.toBeDisabled()
  })

  it('backdates started_at when a past date is chosen', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    const log = vi.spyOn(api, 'logActivity').mockResolvedValue(activityResult('Yoga'))
    renderWithProviders(<ActivityForm open onClose={() => {}} />)

    await screen.findByText('Custom')
    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement
    fireEvent.change(dateInput, { target: { value: '2026-06-15' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. Ultimate frisbee'), {
      target: { value: 'Yoga' },
    })
    fireEvent.click(screen.getByText('Log activity'))

    await waitFor(() => expect(log).toHaveBeenCalledTimes(1))
    const startedAt = log.mock.calls[0][0].started_at!
    expect(new Date(startedAt).getFullYear()).toBe(2026)
    expect(new Date(startedAt).getMonth()).toBe(5) // June (0-indexed)
    expect(new Date(startedAt).getDate()).toBe(15)
  })

  it('seeds the date from defaultDate (e.g. a tapped Plan-calendar day)', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    renderWithProviders(<ActivityForm open defaultDate="2026-07-10" onClose={() => {}} />)
    await screen.findByText('Custom')
    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement
    expect(dateInput.value).toBe('2026-07-10')
  })

  // ------------------------------------------------------------------------ //
  // Route-capable templates (walk/run/hike): manual measurements + optional pack.
  // ------------------------------------------------------------------------ //
  it('logs a route-capable activity with no pack — pack/bodyweight omitted entirely', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    const log = vi.spyOn(api, 'logActivity').mockResolvedValue(activityResult('Walk'))
    renderWithProviders(<ActivityForm open onClose={() => {}} />)

    fireEvent.change(await screen.findByLabelText(/Activity/), { target: { value: 'walk' } })
    // Bodyweight is never shown unless a pack weight has been entered.
    expect(screen.queryByLabelText(/Bodyweight/)).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/Distance/), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText(/Elevation gain/), { target: { value: '40' } })
    fireEvent.click(screen.getByText('Log activity'))

    await waitFor(() => expect(log).toHaveBeenCalledTimes(1))
    expect(log.mock.calls[0][0]).toMatchObject({
      template_key: 'walk',
      distance: 2,
      elevation_gain: 40,
      source: 'manual',
    })
    expect(log.mock.calls[0][0].pack_weight).toBeNull()
    expect(log.mock.calls[0][0].bodyweight).toBeNull()
  })

  it('logs a loaded hike with pack + bodyweight and shows the computed load', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    const log = vi
      .spyOn(api, 'logActivity')
      .mockResolvedValue(activityResult('Hike', { pack_weight_kg: 20.4, metabolic_cost_kj: 4184 }))
    renderWithProviders(<ActivityForm open onClose={() => {}} />)

    fireEvent.change(await screen.findByLabelText(/Activity/), { target: { value: 'hike' } })
    expect(await screen.findByText(/Pack weight \(lb/)).toBeInTheDocument()
    expect(screen.getByText(/Distance \(mi\)/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/Pack weight/), { target: { value: '45' } })
    fireEvent.change(await screen.findByLabelText(/Bodyweight/), { target: { value: '180' } })

    fireEvent.click(screen.getByText('Log activity'))

    await waitFor(() => expect(log).toHaveBeenCalledTimes(1))
    expect(log.mock.calls[0][0]).toMatchObject({
      template_key: 'hike',
      pack_weight: 45,
      bodyweight: 180,
      terrain: 'trail',
    })
    // Success view surfaces the load (4184 kJ → 1,000 kcal).
    expect(await screen.findByText(/1,000 kcal/)).toBeInTheDocument()
  })

  it('remembers pack + bodyweight for next time, only when a pack was actually logged', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    vi.spyOn(api, 'logActivity').mockResolvedValue(activityResult('Hike', { pack_weight_kg: 20.4 }))
    renderWithProviders(<ActivityForm open onClose={() => {}} />)

    fireEvent.change(await screen.findByLabelText(/Activity/), { target: { value: 'hike' } })
    fireEvent.change(screen.getByLabelText(/Pack weight/), { target: { value: '45' } })
    fireEvent.change(await screen.findByLabelText(/Bodyweight/), { target: { value: '180' } })
    fireEvent.click(screen.getByText('Log activity'))

    await waitFor(() => expect(localStorage.getItem('vires.activity.lastPack')).toBe('45'))
    expect(localStorage.getItem('vires.activity.lastBody')).toBe('180')
  })

  it('renaming a hike preserves its exact distance, elevation gain and source', async () => {
    const hike = activityResult('Hike', {
      template_key: 'hike',
      distance_m: 8046,
      elevation_gain_m: 305,
      source: 'gpx',
    })
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    vi.spyOn(api, 'getWorkout').mockResolvedValue(hike)
    const save = vi.spyOn(api, 'updateWorkout').mockResolvedValue({ ...hike, name: 'Morning hike' })
    renderWithProviders(<ActivityForm open sessionId={hike.id} onClose={() => {}} />)

    expect(await screen.findByLabelText('Distance (mi)')).toHaveValue(5)
    expect(screen.getByLabelText('Elevation gain (ft)')).toHaveValue(1001)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Morning hike' } })
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    const [id, patch] = save.mock.calls[0]
    expect(id).toBe(hike.id)
    expect(patch.name).toBe('Morning hike')
    expect(patch).not.toHaveProperty('distance')
    expect(patch).not.toHaveProperty('elevation_gain')
    expect(patch).not.toHaveProperty('source')
  })

  it('shows the planning block for a future date — with NO separate sport field', async () => {
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue(TEMPLATES)
    vi.spyOn(api, 'listObjectives').mockResolvedValue([])
    const log = vi.spyOn(api, 'logActivity').mockResolvedValue(activityResult('Rainier carry'))
    renderWithProviders(<ActivityForm open onClose={() => {}} />)

    await screen.findByText('Custom')
    // No planning block for a today-dated log.
    expect(screen.queryByText('Repeats weekly')).not.toBeInTheDocument()

    const dateInput = document.querySelector('input[type="date"]') as HTMLInputElement
    fireEvent.change(dateInput, { target: { value: '2030-01-01' } })
    expect(screen.getByText('Repeats weekly')).toBeInTheDocument()
    // The Activity picker IS the sport — no duplicate field. (The sport-keyed
    // coach needs-analysis lives on Objectives / ObjectiveSheet.)
    expect(screen.queryByLabelText(/[Ss]port/)).not.toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('e.g. Ultimate frisbee'), {
      target: { value: 'Rainier carry' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add activity' }))

    await waitFor(() => expect(log).toHaveBeenCalledTimes(1))
    expect(log.mock.calls[0][0]).toMatchObject({ name: 'Rainier carry' })
    // sport is never sent — existing values survive edits via exclude_unset.
    expect('sport' in log.mock.calls[0][0]).toBe(false)
  })
})
