import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent, waitFor } from '@testing-library/react'
import {
  renderWithProviders,
  SETTINGS,
  makeBrief,
  makeExercise,
  makeSession,
  makeSessionExercise,
  makeSet,
  makeTemplateSummary,
  memBackend,
} from '../test/utils'
import WorkoutPage, { ACTIVE_KEY } from './WorkoutPage'
import { reorderedIds } from '../components/workout/ActiveWorkout'
import WaitingSets from '../components/WaitingSets'
import { api } from '../lib/api'
import { idbBackend } from '../lib/setQueue'

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem(ACTIVE_KEY)
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS)
  vi.spyOn(api, 'pendingAilmentCheckIns').mockResolvedValue([])
})

describe('WorkoutPage — StartView (no active workout)', () => {
  it('lists routines and starts an empty workout', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary({ id: 7, name: 'Push Day' })])
    const start = vi.spyOn(api, 'startWorkout').mockResolvedValue(makeSession({ id: 42 }))
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ id: 42 }))

    renderWithProviders(<WorkoutPage />)
    expect(await screen.findByText('Train')).toBeInTheDocument()
    expect(await screen.findByText('Push Day')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Start empty workout'))
    await waitFor(() => expect(start).toHaveBeenCalledWith({ template_id: null }))
    // active id persisted → ActiveWorkout renders
    await waitFor(() => expect(localStorage.getItem(ACTIVE_KEY)).toBe('42'))
  })

  it('starts from a routine', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([makeTemplateSummary({ id: 7, name: 'Push Day' })])
    const start = vi.spyOn(api, 'startWorkout').mockResolvedValue(makeSession({ id: 9 }))
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ id: 9 }))
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('Start'))
    await waitFor(() => expect(start).toHaveBeenCalledWith({ template_id: 7 }))
  })

  it('shows an empty state with no routines', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    renderWithProviders(<WorkoutPage />)
    expect(await screen.findByText('No routines yet')).toBeInTheDocument()
  })

  it('opens the activity log sheet from "Log an activity"', async () => {
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    vi.spyOn(api, 'listActivityTemplates').mockResolvedValue([])
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('🏃 Log an activity'))
    expect(await screen.findByText('Add activity')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('e.g. Ultimate frisbee')).toBeInTheDocument()
  })

  // the Train tab's ad-hoc/template start used to skip the
  // same-day ailment check-in gate entirely (only PlanPage's planned-start
  // path had it).
  it('gates an empty-workout start on a pending ailment check-in', async () => {
    const pendingAilment = {
      ailment: {
        id: 3,
        label: 'Left knee',
        onset_date: '2026-07-08',
        notes: null,
        status: 'active' as const,
        resolved_at: null,
        created_at: '2026-07-08T00:00:00Z',
        updated_at: '2026-07-08T00:00:00Z',
        latest_severity: 4,
        latest_check_in_date: '2026-07-08',
        check_ins: [],
      },
      last_severity: 4,
      last_check_in_date: '2026-07-08',
    }
    vi.spyOn(api, 'pendingAilmentCheckIns').mockResolvedValue([pendingAilment])
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    const addCheckIn = vi.spyOn(api, 'addAilmentCheckIn').mockResolvedValue({
      id: 1,
      ailment_id: 3,
      check_in_date: '2026-07-10',
      severity: 4,
      note: null,
      created_at: '2026-07-10T00:00:00Z',
    })
    const start = vi.spyOn(api, 'startWorkout').mockResolvedValue(makeSession({ id: 42 }))
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ id: 42 }))

    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('Start empty workout'))

    // The check-in modal blocks the start until submitted.
    expect(await screen.findByText('Ailment check-in')).toBeInTheDocument()
    expect(screen.getByText('Left knee')).toBeInTheDocument()
    expect(start).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('Continue to workout'))
    await waitFor(() => expect(addCheckIn).toHaveBeenCalledWith(3, { severity: 4 }))
    await waitFor(() => expect(start).toHaveBeenCalledWith({ template_id: null }))
  })
})

describe('WorkoutPage — ActiveWorkout', () => {
  beforeEach(() => localStorage.setItem(ACTIVE_KEY, '10'))

  it('self-heals to the start view when the active session was deleted (404)', async () => {
    // localStorage points at session 10, but it was deleted → getWorkout 404s.
    vi.spyOn(api, 'getWorkout').mockRejectedValue(new Error('404: Workout not found'))
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    renderWithProviders(<WorkoutPage />)
    // falls back to StartView instead of spinning forever, and clears the pointer
    expect(await screen.findByText('Start empty workout')).toBeInTheDocument()
    await waitFor(() => expect(localStorage.getItem(ACTIVE_KEY)).toBeNull())
  })

  it('shows a retry/clear error state (not an infinite spinner) on a non-404 failure', async () => {
    // A transient/server error settles the query with no data and no automatic
    // retry beyond the built-in 2 — without an explicit error branch this used
    // to render <Spinner/> forever (the "wheel of death" bug).
    vi.spyOn(api, 'getWorkout').mockRejectedValue(new Error('500: internal error'))
    renderWithProviders(<WorkoutPage />)
    // The query's own retry (2 retries, default backoff) runs before settling.
    expect(await screen.findByText("Couldn't load this workout", {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText('Retry')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Clear active workout'))
    await waitFor(() => expect(localStorage.getItem(ACTIVE_KEY)).toBeNull())
  })

  it('renders the active session with its exercises and sets', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    renderWithProviders(<WorkoutPage />)
    expect(await screen.findByText('Push Day')).toBeInTheDocument()
    expect(screen.getByText('Bench Press')).toBeInTheDocument()
    expect(screen.getByText('Finish')).toBeInTheDocument()
    expect(screen.getByText('+ Add exercise')).toBeInTheDocument()
    expect(screen.getByDisplayValue('135')).toBeInTheDocument() // weight cell
  })

  it('adds a set (uses target/ghost values)', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const log = vi.spyOn(api, 'logSet').mockResolvedValue(makeSet({ id: 1001 }))
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('+ Add set'))
    // Set creation now goes through the offline-first path: when
    // online it POSTs immediately, but carries a client-generated UUID for
    // idempotent replay, so the body includes a non-deterministic client_uuid.
    await waitFor(() =>
      expect(log).toHaveBeenCalledWith(
        10,
        100,
        expect.objectContaining({
          reps: 8,
          weight: 135,
          done: false,
          client_uuid: expect.any(String),
        }),
        expect.any(AbortSignal),
      ),
    )
  })

  it('marks a set done and starts the rest timer', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet({ completed_at: '2026-06-28T18:05:00Z' }))
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Bench Press')
    fireEvent.click(screen.getByTitle('Mark done'))
    await waitFor(() => expect(upd).toHaveBeenCalled())
    expect(upd.mock.calls[0][3]).toMatchObject({ done: true })
    // rest timer bar appears
    expect(await screen.findByText('Rest')).toBeInTheDocument()
    expect(screen.getByText('Skip')).toBeInTheDocument()
  })

  it('a set or a value that is changed without a connection is lost, or the workout finishes without it', async () => {
    const phone = memBackend()
    for (const name of ['getAll', 'put', 'delete', 'update'] as const) vi.spyOn(idbBackend, name).mockImplementation(phone[name] as never)
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const sets = [makeSet(), makeSet({ id: 1001, set_number: 2 })]
    const load = vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [makeSessionExercise({ sets })] }))
    const upd = vi.spyOn(api, 'updateSet').mockRejectedValue(new Error('Failed to fetch'))
    const finish = vi.spyOn(api, 'finishWorkout').mockResolvedValue(makeSession())
    const alert = vi.spyOn(window, 'alert').mockReturnValue()
    const first = renderWithProviders(<><WaitingSets /><WorkoutPage /></>)
    const [weight] = await screen.findAllByDisplayValue('135')
    fireEvent.change(weight, { target: { value: '145' } })
    fireEvent.blur(weight)
    await waitFor(() => expect(screen.getAllByDisplayValue('145')).toHaveLength(2))
    fireEvent.click(screen.getAllByTitle('Mark done')[0])
    expect(await screen.findByText('Rest')).toBeInTheDocument()
    expect(await screen.findByText(/changes not sent yet: 2/)).toBeInTheDocument()
    expect(upd).not.toHaveBeenCalled()
    expect(alert).not.toHaveBeenCalled()
    first.unmount()

    // Opened again: the server, or the service worker's copy, still has the old workout.
    renderWithProviders(<WorkoutPage />)
    await waitFor(() => expect(screen.getAllByDisplayValue('145')).toHaveLength(2))
    expect(screen.getAllByTitle('Mark done')[0]).toHaveClass('bg-emerald-500')
    // An answer that fails later must not take the workout away.
    load.mockRejectedValue(new Error('Failed to fetch'))
    fireEvent.click(screen.getByText('Finish'))
    fireEvent.click(await screen.findByText('Skip', { selector: '.pt-1 button' }))
    await waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining('Failed to fetch')))
    expect(finish).not.toHaveBeenCalled()
    expect(screen.getAllByTitle('Mark done')[0]).toHaveClass('bg-emerald-500')
    upd.mockResolvedValue(makeSet())
    fireEvent.click(screen.getByText('Skip', { selector: '.pt-1 button' }))
    await waitFor(() => expect(finish).toHaveBeenCalled())
    expect(upd).toHaveBeenCalledWith(10, 100, 1000, { weight: 145, done: true, reps: 8 }, expect.any(AbortSignal))
    expect(upd).toHaveBeenCalledWith(10, 100, 1001, { weight: 145 }, expect.any(AbortSignal))
  })

  it('skips the rest timer when the per-exercise toggle is off', async () => {
    localStorage.setItem('vires.restOn.100', '0')
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet({ completed_at: '2026-06-28T18:05:00Z' }))
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Bench Press')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByTitle('Mark done'))
    await waitFor(() => expect(api.updateSet).toHaveBeenCalled())
    // no rest bar appears because the timer is disabled for this exercise
    expect(screen.queryByText('Rest')).not.toBeInTheDocument()
    localStorage.removeItem('vires.restOn.100')
  })

  it('renders a drag handle for each exercise', async () => {
    const a = makeSessionExercise({ id: 100, order_index: 0, exercise: makeBrief({ name: 'Bench Press' }) })
    const b = makeSessionExercise({ id: 101, order_index: 1, exercise: makeBrief({ id: 2, name: 'Squat' }) })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [a, b] }))
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Squat')
    expect(screen.getByLabelText('Drag to reorder Bench Press')).toBeInTheDocument()
    expect(screen.getByLabelText('Drag to reorder Squat')).toBeInTheDocument()
  })

  // dnd-kit's pointer sensor needs real pointer-drag geometry that jsdom
  // doesn't provide meaningfully — the actual drag gesture is verified by
  // hand in-browser. This covers the pure id-reorder logic the drop handler
  // (WorkoutPage's DndContext onDragEnd) calls into.
  it('reorderedIds moves the dragged id to the drop target position', () => {
    expect(reorderedIds([100, 101, 102], 100, 102)).toEqual([101, 102, 100])
    expect(reorderedIds([100, 101, 102], 102, 100)).toEqual([102, 100, 101])
    expect(reorderedIds([100, 101], 100, 100)).toBeNull() // dropped on itself
    expect(reorderedIds([100, 101], 999, 101)).toBeNull() // unknown id
  })

  it('edits the rest duration ad hoc', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const upd = vi.spyOn(api, 'updateWorkoutExercise').mockResolvedValue(makeSessionExercise())
    renderWithProviders(<WorkoutPage />)
    const rest = await screen.findByDisplayValue('90') // rest_seconds seeded at 90
    fireEvent.change(rest, { target: { value: '120' } })
    fireEvent.blur(rest)
    await waitFor(() => expect(upd).toHaveBeenCalledWith(10, 100, { rest_seconds: 120 }))
  })

  it('edits weight on blur', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    renderWithProviders(<WorkoutPage />)
    const weight = await screen.findByDisplayValue('135')
    fireEvent.change(weight, { target: { value: '145' } })
    fireEvent.blur(weight)
    await waitFor(() => expect(upd).toHaveBeenCalledWith(10, 100, 1000, { weight: 145 }, expect.any(AbortSignal)))
  })

  it('cascades a weight edit into the subsequent sets', async () => {
    const se = makeSessionExercise({
      id: 100,
      sets: [
        makeSet({ id: 1000, set_number: 1, weight: 135 }),
        makeSet({ id: 1001, set_number: 2, weight: 135 }),
        makeSet({ id: 1002, set_number: 3, weight: 135 }),
      ],
    })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [se] }))
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Bench Press')
    const weights = screen.getAllByDisplayValue('135')
    fireEvent.change(weights[0], { target: { value: '145' } }) // edit set 1
    fireEvent.blur(weights[0])
    // set 1 saved, and sets 2 + 3 auto-populate to 145
    await waitFor(() => expect(upd).toHaveBeenCalledWith(10, 100, 1000, { weight: 145 }, expect.any(AbortSignal)))
    await waitFor(() => expect(upd).toHaveBeenCalledWith(10, 100, 1001, { weight: 145 }, expect.any(AbortSignal)))
    expect(upd).toHaveBeenCalledWith(10, 100, 1002, { weight: 145 }, expect.any(AbortSignal))
  })

  it('uses the freshly edited rest value when a set is completed immediately', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'updateWorkoutExercise').mockResolvedValue(makeSessionExercise())
    vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet({ completed_at: 'x' }))
    renderWithProviders(<WorkoutPage />)
    const rest = await screen.findByDisplayValue('90') // rest seeded at 90
    fireEvent.change(rest, { target: { value: '60' } }) // change but don't blur/persist
    fireEvent.click(screen.getByTitle('Mark done'))
    // the rest bar counts down from the NEW 60, not the stale persisted 90
    expect(await screen.findByText('Rest')).toBeInTheDocument()
    expect((screen.getByLabelText('Set timer seconds') as HTMLInputElement).value).toBe('60')
  })

  it('vibrates as a confirmation ping when a set is marked done', async () => {
    const vibrate = vi.fn()
    Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet({ completed_at: 'x' }))
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Bench Press')
    fireEvent.click(screen.getByTitle('Mark done'))
    await waitFor(() => expect(vibrate).toHaveBeenCalled())
  })

  it('toggles warm-up and deletes a set', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    const del = vi.spyOn(api, 'deleteSet').mockResolvedValue(undefined as unknown as void)
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByTitle('Toggle warm-up'))
    await waitFor(() => expect(upd).toHaveBeenCalledWith(10, 100, 1000, { is_warmup: true }, expect.any(AbortSignal)))
    fireEvent.click(screen.getByText('✕'))
    await waitFor(() => expect(del).toHaveBeenCalledWith(10, 100, 1000))
  })

  it('removes an exercise', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const rm = vi.spyOn(api, 'removeWorkoutExercise').mockResolvedValue(undefined as unknown as void)
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('remove'))
    await waitFor(() => expect(rm).toHaveBeenCalledWith(10, 100))
  })

  it('replaces an exercise with a suggested similar one in place', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'similarExercises').mockResolvedValue([
      {
        exercise: makeBrief({ id: 55, name: 'Dumbbell Bench Press' }),
        verdict: 'equivalent',
        same_pattern: true,
        muscle_overlap: 0.8,
        equipment_changed: true,
        rationale: 'Solid equivalent.',
      },
    ])
    const replace = vi
      .spyOn(api, 'replaceWorkoutExercise')
      .mockResolvedValue(makeSessionExercise({ exercise: makeBrief({ id: 55 }) }))

    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('replace'))
    // Sheet opens on the ranked similar-exercise list — no search/drag needed.
    expect(await screen.findByText('Replace Bench Press')).toBeInTheDocument()
    fireEvent.click(await screen.findByText('Dumbbell Bench Press'))
    await waitFor(() => expect(replace).toHaveBeenCalledWith(10, 100, 55))
  })

  it('replaces via free search when no suggestion fits', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'similarExercises').mockResolvedValue([])
    vi.spyOn(api, 'listExercises').mockResolvedValue([makeExercise({ id: 77, name: 'Machine Chest Press' })])
    const replace = vi
      .spyOn(api, 'replaceWorkoutExercise')
      .mockResolvedValue(makeSessionExercise({ exercise: makeBrief({ id: 77 }) }))

    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('replace'))
    fireEvent.change(await screen.findByPlaceholderText('Or search for any exercise…'), {
      target: { value: 'chest press' },
    })
    fireEvent.click(await screen.findByText('Machine Chest Press'))
    await waitFor(() => expect(replace).toHaveBeenCalledWith(10, 100, 77))
  })

  it('finishes the workout by skipping the end-of-workout rating', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const fin = vi.spyOn(api, 'finishWorkout').mockResolvedValue(makeSession({ ended_at: 'x' }))
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('Finish')) // header → opens the finish sheet
    fireEvent.click(await screen.findByText('Skip'))
    await waitFor(() => expect(fin).toHaveBeenCalledWith(10, undefined))
    await waitFor(() => expect(localStorage.getItem(ACTIVE_KEY)).toBeNull())
  })

  it('records the end-of-workout energy + intensity + challenge ratings on finish', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const fin = vi.spyOn(api, 'finishWorkout').mockResolvedValue(makeSession({ ended_at: 'x' }))
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('Finish')) // open sheet
    fireEvent.click(await screen.findByLabelText('Energy level 8'))
    fireEvent.click(await screen.findByLabelText('Workout intensity 6'))
    fireEvent.click(await screen.findByLabelText('Workout challenge 3'))
    // Two "Finish" buttons now exist (header + sheet) — the sheet's is last.
    const finishButtons = screen.getAllByText('Finish')
    fireEvent.click(finishButtons[finishButtons.length - 1])
    await waitFor(() =>
      expect(fin).toHaveBeenCalledWith(10, {
        energy_level: 8,
        workout_intensity: 6,
        challenge_level: 3,
      }),
    )
  })

  it('edits session tags (also how pre-workout fuel like coffee/creatine is logged now)', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const upd = vi.spyOn(api, 'updateWorkout').mockResolvedValue(makeSession())
    renderWithProviders(<WorkoutPage />)
    expect(screen.queryByText('Pre-workout food / drink / supps')).not.toBeInTheDocument()
    const tagInput = await screen.findByPlaceholderText('+ add tag')
    fireEvent.change(tagInput, { target: { value: 'coffee' } })
    fireEvent.keyDown(tagInput, { key: 'Enter' })
    await waitFor(() => expect(upd).toHaveBeenCalledWith(10, { tags: ['coffee'] }))
  })

  it('discards the workout after confirm', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    const del = vi.spyOn(api, 'deleteWorkout').mockResolvedValue(undefined as unknown as void)
    vi.stubGlobal('confirm', () => true)
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('Discard workout'))
    await waitFor(() => expect(del).toHaveBeenCalledWith(10))
  })

  it('opens the exercise picker', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('+ Add exercise'))
    expect(await screen.findByText('Add exercise')).toBeInTheDocument() // picker sheet title
  })

  it('adds an ad-hoc exercise seeded with the default sets/reps', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'listExercises').mockResolvedValue([makeExercise({ id: 9, name: 'Lat Pulldown' })])
    const add = vi.spyOn(api, 'addWorkoutExercise').mockResolvedValue(makeSessionExercise())
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('+ Add exercise'))
    fireEvent.change(await screen.findByPlaceholderText(/Search/), { target: { value: 'lat' } })
    fireEvent.click(await screen.findByText('Lat Pulldown'))
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(10, {
        exercise_id: 9,
        target_sets: SETTINGS.default_sets,
        target_reps: SETTINGS.default_reps,
      }),
    )
  })

  it('renders a previous-performance hint', async () => {
    const se = makeSessionExercise({
      previous_performance: {
        session_id: 5,
        session_name: 'Prev',
        date: '2026-06-21',
        sets: [
          { set_number: 1, reps: 8, weight: 130, rpe: null, duration_seconds: null, is_warmup: false },
        ],
      },
    })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [se] }))
    renderWithProviders(<WorkoutPage />)
    expect(await screen.findByText(/Last time/)).toHaveTextContent('130lb×8')
  })

  it('renders a previous-performance hint as a duration for a timed exercise', async () => {
    const se = makeSessionExercise({
      exercise: makeBrief({ id: 2, name: 'Plank', is_timed: true, equipment: 'bodyweight' }),
      previous_performance: {
        session_id: 5,
        session_name: 'Prev',
        date: '2026-06-21',
        sets: [
          { set_number: 1, reps: null, weight: 0, rpe: null, duration_seconds: 45, is_warmup: false },
        ],
      },
    })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [se] }))
    renderWithProviders(<WorkoutPage />)
    expect(await screen.findByText(/Last time/)).toHaveTextContent('0:45')
  })

  it('handles a timed (hold) exercise: start hold + mark done', async () => {
    const timed = makeSessionExercise({
      id: 200,
      exercise: makeBrief({ id: 2, name: 'Plank', is_timed: true, equipment: 'bodyweight' }),
      target_duration_seconds: 45,
      sets: [makeSet({ id: 2000, reps: null, weight: null, duration_seconds: 45 })],
    })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [timed] }))
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Plank')
    fireEvent.click(screen.getByTitle('Start hold')) // ▶ → hold timer
    expect(await screen.findByText('Hold')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('Mark done')) // ✓
    await waitFor(() => expect(upd).toHaveBeenCalled())
    expect(upd.mock.calls[0][3]).toMatchObject({ done: true, duration_seconds: 45 })
  })

  it('finishing a hold via "Done" logs the set and rolls into the rest timer', async () => {
    // Regression: tapping the hold bar's button when you finish a plank used to
    // just abort the countdown ("Stop") — the set was never logged and rest
    // never started. It now completes the set and kicks off rest.
    const timed = makeSessionExercise({
      id: 200,
      exercise: makeBrief({ id: 2, name: 'Plank', is_timed: true, equipment: 'bodyweight' }),
      target_duration_seconds: 45,
      rest_seconds: 90,
      sets: [makeSet({ id: 2000, reps: null, weight: null, duration_seconds: 45 })],
    })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [timed] }))
    const upd = vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet())
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Plank')
    fireEvent.click(screen.getByTitle('Start hold')) // ▶ → hold timer
    expect(await screen.findByText('Hold')).toBeInTheDocument()

    fireEvent.click(screen.getByText('Done')) // finish the hold
    await waitFor(() => expect(upd).toHaveBeenCalled())
    expect(upd.mock.calls[0][3]).toMatchObject({ done: true, duration_seconds: 45 })
    // rest timer kicks in
    expect(await screen.findByText('Rest')).toBeInTheDocument()
  })

  it('hides the weight column when its toggle is turned off', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    renderWithProviders(<WorkoutPage />)
    expect(await screen.findByDisplayValue('135')).toBeInTheDocument() // weight cell visible
    fireEvent.click(screen.getByRole('button', { name: 'Weight' }))
    expect(screen.queryByDisplayValue('135')).not.toBeInTheDocument()
    expect(localStorage.getItem('vires.col.weight.100')).toBe('0')
    localStorage.removeItem('vires.col.weight.100')
  })

  it('enables a hold timer on a rep exercise via the Timer toggle', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Bench Press')
    expect(screen.queryByTitle('Start hold')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Timer' }))
    expect(screen.getByTitle('Start hold')).toBeInTheDocument()
    expect(localStorage.getItem('vires.col.timer.100')).toBe('1')
    localStorage.removeItem('vires.col.timer.100')
  })

  it('exposes an editable seconds field on the running rest bar', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet({ completed_at: '2026-06-28T18:05:00Z' }))
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Bench Press')
    fireEvent.click(screen.getByTitle('Mark done'))
    await screen.findByText('Rest')
    const secs = screen.getByLabelText('Set timer seconds') as HTMLInputElement
    expect(secs.value).toBe('90') // seeded from the rest duration
    fireEvent.change(secs, { target: { value: '45' } })
    fireEvent.blur(secs)
    expect(secs.value).toBe('45')
  })

  it('renders the rest bar directly beneath the set that triggered it', async () => {
    const se = makeSessionExercise({
      sets: [makeSet({ id: 1000, set_number: 1 }), makeSet({ id: 1001, set_number: 2 })],
    })
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession({ exercises: [se] }))
    vi.spyOn(api, 'updateSet').mockResolvedValue(makeSet({ completed_at: '2026-06-28T18:05:00Z' }))
    renderWithProviders(<WorkoutPage />)
    await screen.findByText('Bench Press')
    fireEvent.click(screen.getAllByTitle('Mark done')[0]) // complete the first set
    const restBar = await screen.findByText('Rest')
    const set1 = screen.getByRole('button', { name: '1' })
    const set2 = screen.getByRole('button', { name: '2' })
    // bar sits after set 1 and before set 2
    expect(set1.compareDocumentPosition(restBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(restBar.compareDocumentPosition(set2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// --------------------------------------------------------------------------- //
// Regression cover for the 2026-08-03 incident: the API was wedged (vires.service
// pinned at its cgroup MemoryHigh, answering nothing), every write rejected, and
// the UI showed no sign of it — ✓ did not tick, "replace" did nothing, "Finish"
// sat on "Finishing…". Reads kept rendering from the service worker cache, so the
// app looked alive while every tap was discarded.
describe('WorkoutPage — a failed write is never silent', () => {
  beforeEach(() => {
    localStorage.setItem(ACTIVE_KEY, '10')
    vi.spyOn(window, 'alert').mockImplementation(() => {})
  })

  it('surfaces a failed set completion and does not start the rest timer', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(
      makeSession({
        exercises: [
          makeSessionExercise({ id: 100, sets: [makeSet({ id: 1, set_number: 1, reps: 10 })] }),
        ],
      }),
    )
    const update = vi
      .spyOn(api, 'updateSet')
      .mockRejectedValue(new Error('502: Bad Gateway'))

    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByTitle('Mark done'))

    await waitFor(() => expect(update).toHaveBeenCalled())
    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('log that set')),
    )
    // The rest countdown must NOT have started: a set that did not log must
    // not start a rest timer or otherwise claim it was recorded. The countdown
    // renders its own seconds field, which nothing else on the page does.
    expect(screen.queryByLabelText('Set timer seconds')).not.toBeInTheDocument()
  })

  it('surfaces a failed replace instead of closing the sheet silently', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'similarExercises').mockResolvedValue([
      {
        exercise: makeBrief({ id: 55, name: 'Dumbbell Bench Press' }),
        verdict: 'equivalent',
        same_pattern: true,
        muscle_overlap: 0.8,
        equipment_changed: true,
        rationale: 'Solid equivalent.',
      },
    ])
    vi.spyOn(api, 'replaceWorkoutExercise').mockRejectedValue(new Error('502: Bad Gateway'))

    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('replace'))
    fireEvent.click(await screen.findByText('Dumbbell Bench Press'))

    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('Dumbbell Bench Press')),
    )
  })

  it('surfaces a failed finish rather than dropping out of "Finishing…"', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'finishWorkout').mockRejectedValue(new Error('502: Bad Gateway'))

    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('Finish'))
    fireEvent.click(await screen.findByText('Skip'))

    await waitFor(() =>
      expect(window.alert).toHaveBeenCalledWith(expect.stringContaining('finish this workout')),
    )
  })
})

describe('WorkoutPage — replacing with an exercise the catalog lacks', () => {
  beforeEach(() => localStorage.setItem(ACTIVE_KEY, '10'))

  it('offers to create the searched name and uses it for the swap', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'similarExercises').mockResolvedValue([])
    vi.spyOn(api, 'listExercises').mockResolvedValue([
      makeExercise({ id: 319, name: 'Hanging Leg Raise' }),
      makeExercise({ id: 44, name: 'Bent-Knee Hip Raise' }),
    ])
    const create = vi.spyOn(api, 'createExercise').mockResolvedValue({
      created: true,
      reason: 'created',
      exercise: makeExercise({ id: 900, name: 'Hanging Knee Raise' }),
      duplicate_of: null,
      similar_to: null,
      similar_to_similarity: null,
    })
    const replace = vi
      .spyOn(api, 'replaceWorkoutExercise')
      .mockResolvedValue(makeSessionExercise({ exercise: makeBrief({ id: 900 }) }))

    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('replace'))
    fireEvent.change(await screen.findByPlaceholderText('Or search for any exercise…'), {
      target: { value: 'hanging knee raise' },
    })

    fireEvent.click(await screen.findByRole('button', { name: /and use it here/ }))
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({ name: 'hanging knee raise', force: false }),
    )
    // Created AND swapped in, in one tap — not created and left for the user
    // to search again.
    await waitFor(() => expect(replace).toHaveBeenCalledWith(10, 100, 900))
  })

  it('uses the existing exercise when the name is already in the catalog', async () => {
    vi.spyOn(api, 'getWorkout').mockResolvedValue(makeSession())
    vi.spyOn(api, 'similarExercises').mockResolvedValue([])
    vi.spyOn(api, 'listExercises').mockResolvedValue([
      makeExercise({ id: 319, name: 'Hanging Leg Raise' }),
      makeExercise({ id: 320, name: 'Hanging Pike' }),
    ])
    renderWithProviders(<WorkoutPage />)
    fireEvent.click(await screen.findByText('replace'))
    fireEvent.change(await screen.findByPlaceholderText('Or search for any exercise…'), {
      target: { value: 'Hanging Pike' },
    })
    expect(await screen.findByText('Hanging Pike')).toBeInTheDocument()
    // Exact match present → no create affordance, which would only produce the
    // server's duplicate prompt.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /and use it here/ })).not.toBeInTheDocument(),
    )
  })
})
