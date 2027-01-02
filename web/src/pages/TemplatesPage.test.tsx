import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import {
  renderWithProviders,
  SETTINGS,
  makeBrief,
  makeExercise,
  makeTemplate,
  makeTemplateSummary,
} from '../test/utils'
import TemplatesPage from './TemplatesPage'
import { api, FetchError } from '../lib/api'

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS)
})

describe('TemplatesPage', () => {
  it('lists routines', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary({ name: 'Leg Day', exercise_count: 4 })])
    renderWithProviders(<TemplatesPage />)
    expect(await screen.findByText('Leg Day')).toBeInTheDocument()
    expect(screen.getByText('4 exercises')).toBeInTheDocument()
  })

  it('shows an empty state', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    renderWithProviders(<TemplatesPage />)
    expect(await screen.findByText('No routines yet')).toBeInTheDocument()
  })

  it('creates a new routine with an exercise', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    vi.spyOn(api, 'listExercises').mockResolvedValue([makeExercise({ id: 5, name: 'Squat', equipment: 'barbell' })])
    const create = vi.spyOn(api, 'createTemplate').mockResolvedValue(makeTemplate({ id: 2, name: 'Lower' }))
    renderWithProviders(<TemplatesPage />)
    fireEvent.click(await screen.findByText('New'))
    expect(await screen.findByText('New routine')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/Routine name/), { target: { value: 'Lower' } })
    fireEvent.click(screen.getByText('+ Add exercise'))
    fireEvent.change(await screen.findByPlaceholderText(/Search/), { target: { value: 'squat' } })
    fireEvent.click(await screen.findByText('Squat'))
    expect(await screen.findByText('Squat')).toBeInTheDocument() // row added to the draft
    fireEvent.click(screen.getByText('Create routine'))
    await waitFor(() => expect(create).toHaveBeenCalled())
    expect(create.mock.calls[0][0]).toMatchObject({ name: 'Lower' })
    expect(create.mock.calls[0][0].exercises[0]).toMatchObject({ exercise_id: 5 })
  })

  it('opens an existing routine for editing', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary({ id: 3, name: 'Push' })])
    vi.spyOn(api, 'getTemplate').mockResolvedValue(
      makeTemplate({
        id: 3,
        name: 'Push',
        exercises: [
          {
            id: 1,
            order_index: 0,
            exercise: makeBrief({ name: 'Bench' }),
            target_sets: 3,
            target_reps: 8,
            target_weight: 135,
            target_duration_seconds: null,
            rest_seconds: 90,
            notes: null,
          },
        ],
      }),
    )
    renderWithProviders(<TemplatesPage />)
    fireEvent.click(await screen.findByText('Push'))
    expect(await screen.findByText('Edit routine')).toBeInTheDocument()
    expect(screen.getByText('Bench')).toBeInTheDocument()
    expect(screen.getByText('Save changes')).toBeInTheDocument()
  })

  it('an edited routine is lost without a word', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary()])
    vi.spyOn(api, 'getTemplate').mockResolvedValue(makeTemplate())
    vi.spyOn(api, 'updateTemplate')
      .mockRejectedValueOnce(new FetchError())
      .mockResolvedValue(makeTemplate({ name: 'Pull' }))
    renderWithProviders(<TemplatesPage />)
    fireEvent.click(await screen.findByText('Push Day'))
    fireEvent.change(await screen.findByPlaceholderText(/Routine name/), { target: { value: 'Pull' } })
    fireEvent.click(screen.getByText('Save changes'))

    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining("Couldn't save that routine")))
    expect(screen.getByPlaceholderText(/Routine name/)).toHaveValue('Pull')
    await waitFor(() => expect(screen.getByText('Save changes')).toBeEnabled())
    fireEvent.click(screen.getByText('Save changes'))
    await waitFor(() => expect(screen.queryByText('Edit routine')).not.toBeInTheDocument())
  })

  it("a routine that can't be opened looks like a dead button", async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary()])
    vi.spyOn(api, 'getTemplate').mockRejectedValueOnce(new FetchError()).mockResolvedValue(makeTemplate())
    renderWithProviders(<TemplatesPage />)
    fireEvent.click(await screen.findByText('Push Day'))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't open that routine. Try again.")
    fireEvent.click(screen.getByText('Push Day'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(await screen.findByText('Edit routine')).toBeInTheDocument()
  })

  it('ignores an earlier open failure after a second tap', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary()])
    vi.spyOn(api, 'getTemplate').mockRejectedValueOnce(new FetchError()).mockResolvedValue(makeTemplate())
    renderWithProviders(<TemplatesPage />)
    const routine = await screen.findByText('Push Day')
    fireEvent.click(routine)
    fireEvent.click(routine)
    expect(await screen.findByText('Edit routine')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('reports a failed routine deletion', async () => {
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary()])
    vi.spyOn(api, 'deleteTemplate').mockRejectedValue(new FetchError())
    renderWithProviders(<TemplatesPage />)
    fireEvent.click(await screen.findByText('Delete'))
    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining("Couldn't delete that routine")))
  })

  it('deletes a routine after confirm', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary({ id: 3, name: 'Old' })])
    const del = vi.spyOn(api, 'deleteTemplate').mockResolvedValue(undefined as unknown as void)
    vi.stubGlobal('confirm', () => true)
    renderWithProviders(<TemplatesPage />)
    fireEvent.click(await screen.findByText('Delete'))
    await waitFor(() => expect(del).toHaveBeenCalledWith(3))
  })

  it('shows coach swap feedback instead of closing when a save swaps an exercise', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary({ id: 3, name: 'Push' })])
    vi.spyOn(api, 'getTemplate').mockResolvedValue(
      makeTemplate({
        id: 3,
        name: 'Push',
        exercises: [
          {
            id: 1,
            order_index: 0,
            exercise: makeBrief({ name: 'Bench' }),
            target_sets: 3,
            target_reps: 8,
            target_weight: 135,
            target_duration_seconds: null,
            rest_seconds: 90,
            notes: null,
          },
        ],
      }),
    )
    const update = vi.spyOn(api, 'updateTemplate').mockResolvedValue(
      makeTemplate({
        id: 3,
        name: 'Push',
        swap_feedback: [
          {
            from_exercise: makeBrief({ id: 1, name: 'Bench' }),
            to_exercise: makeBrief({ id: 2, name: 'Floor Press' }),
            verdict: 'equivalent',
            same_pattern: true,
            muscle_overlap: 0.6,
            equipment_changed: false,
            rationale: 'Solid equivalent — both are horizontal_push pattern.',
          },
        ],
      }),
    )
    renderWithProviders(<TemplatesPage />)
    fireEvent.click(await screen.findByText('Push'))
    fireEvent.click(await screen.findByText('Save changes'))
    await waitFor(() => expect(update).toHaveBeenCalled())

    expect(await screen.findByText('Coach feedback on your changes')).toBeInTheDocument()
    expect(screen.getByText('Bench → Floor Press')).toBeInTheDocument()
    expect(screen.getByText('Solid equivalent')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Done'))
    await waitFor(() =>
      expect(screen.queryByText('Coach feedback on your changes')).not.toBeInTheDocument(),
    )
  })
})
