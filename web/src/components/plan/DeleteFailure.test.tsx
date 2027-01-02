import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, ApiError } from '../../lib/api'
import { makeActiveObjective, makeObjective, renderWithProviders } from '../../test/utils'
import ObjectiveSheet from '../ObjectiveSheet'
import { AgendaSection } from './AgendaSection'
import { GeneralObjectivesSection, ProgramsSection } from './GoalsAndPrograms'

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  vi.spyOn(window, 'alert').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

it('keeps a program visible and reports that it was already deleted', async () => {
  vi.spyOn(api, 'listPrograms').mockResolvedValue([{
    id: 1, name: 'Taper', goal_text: null, coach_summary: null, objective_id: null,
    start_date: '2026-06-29', end_date: '2026-07-02', status: 'active', planned_count: 2, completed_count: 0,
  }])
  vi.spyOn(api, 'deleteProgram').mockRejectedValue(new ApiError(404, null))
  const onChanged = vi.fn()
  renderWithProviders(<ProgramsSection onModify={vi.fn()} onChanged={onChanged} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('It no longer exists.')))
  expect(screen.getByText('Taper')).toBeInTheDocument()
  expect(onChanged).not.toHaveBeenCalled()
})

it.each(['agenda objective', 'standing objective', 'milestone'])(
  'reports a failed %s deletion and refreshes only after a successful retry',
  async (kind) => {
    const objective = kind === 'standing objective'
      ? makeObjective({ kind: 'open_ended', target_date: null })
      : makeObjective()
    const milestone = makeObjective({ id: 2, name: 'Practice hike', parent_objective_id: objective.id, is_primary: false })
    vi.spyOn(api, 'listObjectives').mockResolvedValue([objective, milestone])
    vi.spyOn(api, 'activeObjective').mockResolvedValue(makeActiveObjective({ objective }))
    vi.spyOn(api, 'deleteObjective').mockRejectedValueOnce(new ApiError(503, null)).mockResolvedValue(undefined)

    if (kind === 'agenda objective') {
      vi.spyOn(api, 'listPrograms').mockResolvedValue([])
      renderWithProviders(
        <AgendaSection entries={[]} onEditObjective={vi.fn()} onAddObjective={vi.fn()}
          onGenerate={vi.fn()} onEditActivity={vi.fn()} onAddActivity={vi.fn()} />,
      )
    } else if (kind === 'standing objective') {
      renderWithProviders(<GeneralObjectivesSection onEdit={vi.fn()} />)
    } else {
      renderWithProviders(<ObjectiveSheet open objectiveId={objective.id} onClose={vi.fn()} onSaved={vi.fn()} />)
    }

    const name = kind === 'milestone' ? 'Remove milestone' : `Delete ${objective.name}`
    const button = await screen.findByRole('button', { name })
    fireEvent.click(button)
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringContaining("Couldn't delete")))
    expect(screen.getByText(kind === 'milestone' ? milestone.name : objective.name)).toBeInTheDocument()
    expect(api.listObjectives).toHaveBeenCalledTimes(1)

    fireEvent.click(button)
    await waitFor(() => expect(api.listObjectives).toHaveBeenCalledTimes(2))
  },
)
