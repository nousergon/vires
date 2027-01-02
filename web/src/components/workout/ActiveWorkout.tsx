import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SortableContext, arrayMove, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { api, type WorkoutSession } from '../../lib/api'
import { useCountdown, fmtClock, fireTimerAlert } from '../../lib/timer'
import { useWakeLock } from '../../lib/wakeLock'
import { reportWriteFailure, withWriteFailure } from '../../lib/writeFailure'
import { useSettings } from '../../lib/useSettings'
import { loadWorkout, sendChangesOf, waitingChanges, withChanges } from '../../lib/setSync'
import { useTagSuggestions } from '../../lib/useTagSuggestions'
import { Button, Card, EmptyState, Sheet, Spinner } from '../ui'
import { WAITING_SETS } from '../WaitingSets'
import ExercisePicker from '../ExercisePicker'
import { RatingScale, TagsEditor } from '../SessionDetailSheet'
import ExerciseBlock from './ExerciseBlock'

// Pure reorder logic factored out of the DndContext handler so it's testable
// without simulating real pointer-drag gestures. Returns null when the drop
// is a no-op (dropped on itself, or either id isn't in the list).
export function reorderedIds(ids: number[], activeId: number, overId: number): number[] | null {
  if (activeId === overId) return null
  const from = ids.indexOf(activeId)
  const to = ids.indexOf(overId)
  if (from === -1 || to === -1) return null
  return arrayMove(ids, from, to)
}

// --------------------------------------------------------------------------- //
export type TimerKind = 'rest' | 'hold'
// (kind, seId, setId, secs, onFinish) — setId anchors the inline bar to the set
// that started the timer so it renders directly beneath that row.
export type RunTimer = (kind: TimerKind, seId: number, setId: number, secs: number, onFinish?: () => void) => void
export type TimerCtx = { seId: number; setId: number; kind: TimerKind }

export default function ActiveWorkout({ id, onClear }: { id: number; onClear: () => void }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const settings = useSettings()
  const timer = useCountdown((label) => fireTimerAlert(settings, label))
  const [timerCtx, setTimerCtx] = useState<TimerCtx | null>(null)
  // A small activation distance so a drag only starts once the pointer has
  // actually moved — a plain tap on the ⠿ handle (or the row beneath it)
  // doesn't get intercepted as an accidental drag.
  const dndSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const [pickerOpen, setPickerOpen] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)

  // Keep the screen awake while a timer runs so the end alert reliably fires.
  useWakeLock(timer.running && settings.timer_keep_awake)

  const { data: ws, isLoading, error, refetch, isRefetching } = useQuery({
    queryKey: ['workout', id],
    queryFn: () => loadWorkout(id),
    // Without a connection the service worker answers, and what waits on the phone is laid over it.
    networkMode: 'always',
    refetchOnReconnect: true,
    // A 404 means the active-workout pointer is stale (the session was deleted) —
    // don't retry it; self-heal below. Other errors (transient) still retry.
    retry: (count, err) => !String((err as Error).message).startsWith('404') && count < 2,
  })
  // Recover from a deleted/missing active session: clear the stale pointer so the
  // Train page falls back to the start view instead of spinning forever.
  const missing = !!error && String((error as Error).message).startsWith('404')
  useEffect(() => {
    if (missing) onClear()
  }, [missing, onClear])
  const invalidate = async () => {
    // At once, because the server's answer can take long. If the phone can't be read, loading says so.
    const waiting = await waitingChanges().catch(() => [])
    if (waiting.length) {
      qc.setQueryData<WorkoutSession>(['workout', id], (now) => now && withChanges(now, waiting))
      // This sends them.
      void qc.invalidateQueries({ queryKey: WAITING_SETS })
    }
    await qc.invalidateQueries({ queryKey: ['workout', id] })
  }

  const runTimer: RunTimer = (kind, seId, setId, secs, onFinish) => {
    setTimerCtx({ seId, setId, kind })
    timer.start(
      secs,
      () => {
        setTimerCtx(null)
        onFinish?.()
      },
      kind === 'hold' ? 'Hold complete' : 'Rest over',
    )
  }
  const stopTimer = () => {
    timer.stop()
    setTimerCtx(null)
  }

  const addExercise = useMutation({
    // Seed target_sets/target_reps from the user's defaults so an ad-hoc add
    // gets ready-to-fill set rows immediately, same as adding from a template
    // (the server pre-creates the sets whenever target_sets is present).
    mutationFn: (exerciseId: number) =>
      api.addWorkoutExercise(id, {
        exercise_id: exerciseId,
        target_sets: settings.default_sets,
        target_reps: settings.default_reps,
      }),
    onSuccess: invalidate,
    onError: (e) => reportWriteFailure('add that exercise', e),
  })
  // Drag-and-drop reorder: one batch PATCH with the full new id order.
  // Optimistically reorders the cached exercise list first so the drag lands
  // in place with no flash while the request is in flight.
  const reorder = useMutation({
    mutationFn: (exerciseIds: number[]) => api.reorderWorkoutExercises(id, exerciseIds),
    onMutate: (exerciseIds: number[]) => {
      qc.setQueryData<WorkoutSession>(['workout', id], (prev) => {
        if (!prev) return prev
        const byId = new Map(prev.exercises.map((se) => [se.id, se]))
        return { ...prev, exercises: exerciseIds.map((seId) => byId.get(seId)!) }
      })
    },
    onSettled: invalidate,
    onError: (e) => reportWriteFailure('reorder those exercises', e),
  })
  const finish = useMutation({
    mutationFn: async (
      ratings?: { energy_level?: number; workout_intensity?: number; challenge_level?: number },
    ) => {
      // The plan adapts to what was done, so it must not miss a check mark.
      await sendChangesOf(id)
      return api.finishWorkout(id, ratings)
    },
    // Else it waits without a word while there is no connection, and finishes by itself later.
    networkMode: 'always',
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workouts'] })
      qc.invalidateQueries({ queryKey: WAITING_SETS })
      onClear()
      nav('/history')
    },
    // Without this the sheet just drops back out of "Finishing…" with the
    // workout still open and no reason given — observed 2026-08-03 against a
    // wedged API, where the request never returned at all.
    onError: (e) => reportWriteFailure('finish this workout', e),
  })
  const discard = useMutation({
    mutationFn: () => api.deleteWorkout(id),
    onSuccess: () => onClear(),
    onError: (e) => reportWriteFailure('discard this workout', e),
  })

  if (missing) return null // stale pointer cleared; parent switches to the start view
  if (isLoading) return <Spinner />
  // A settled non-404 error (network blip, 500, etc.) on the first load leaves `ws`
  // undefined with no automatic retry — surface an explicit error state with an
  // escape hatch instead of spinning forever (the "wheel of death" bug).
  if (!ws) {
    return (
      <div className="space-y-3">
        <EmptyState
          title="Couldn't load this workout"
          hint="Check your connection, then retry — or clear it and start fresh."
        />
        <Button className="w-full" onClick={() => refetch()} disabled={isRefetching}>
          Retry
        </Button>
        <button className="w-full py-2 text-sm text-red-400" onClick={onClear}>
          Clear active workout
        </button>
      </div>
    )
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">{ws.name || 'Workout'}</h1>
          <Elapsed start={ws.started_at} />
        </div>
        <Button onClick={() => setFinishOpen(true)} disabled={finish.isPending}>
          Finish
        </Button>
      </div>

      <SessionDetails session={ws} onChanged={invalidate} />

      <DndContext
        sensors={dndSensors}
        collisionDetection={closestCenter}
        onDragEnd={(e: DragEndEvent) => {
          const { active, over } = e
          if (!over) return
          const next = reorderedIds(ws.exercises.map((se) => se.id), active.id as number, over.id as number)
          if (next) reorder.mutate(next)
        }}
      >
        <SortableContext items={ws.exercises.map((se) => se.id)} strategy={verticalListSortingStrategy}>
          <div className="mt-4 space-y-4">
            {ws.exercises.map((se) => (
              <ExerciseBlock
                key={se.id}
                session={ws}
                se={se}
                timer={timer}
                timerCtx={timerCtx}
                runTimer={runTimer}
                stopTimer={stopTimer}
                onChanged={invalidate}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      <Button variant="secondary" className="mt-4 w-full" onClick={() => setPickerOpen(true)}>
        + Add exercise
      </Button>

      <button
        className="mt-6 w-full py-2 text-sm text-red-400"
        onClick={() => {
          if (confirm('Discard this workout?')) discard.mutate()
        }}
      >
        Discard workout
      </button>

      <ExercisePicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onSelect={(ex) => addExercise.mutate(ex.id)}
      />

      <FinishSheet
        open={finishOpen}
        pending={finish.isPending}
        onClose={() => setFinishOpen(false)}
        onFinish={(ratings) => finish.mutate(ratings)}
      />
    </div>
  )
}

// Session-level tracking editor shown at the top of an active workout: freeform
// tags (reusable + one-off custom inputs, including what was eaten/drunk/
// supplemented pre-workout), and an editable start time. Each change persists
// immediately via PATCH /workouts/{id}.
function SessionDetails({
  session,
  onChanged,
}: {
  session: WorkoutSession
  onChanged: () => void
}) {
  const qc = useQueryClient()
  const tagSuggestions = useTagSuggestions()
  const save = async (body: Parameters<typeof api.updateWorkout>[1]) => {
    if (!(await withWriteFailure('save that change', () => api.updateWorkout(session.id, body))))
      return
    // A new tag should show up as a quick-complete suggestion on the NEXT
    // session immediately, not after the query's staleTime lapses.
    if ('tags' in body) qc.invalidateQueries({ queryKey: ['workout-tags'] })
    onChanged()
  }

  return (
    <Card className="mt-4">
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">Tags</div>
      <TagsEditor
        tags={session.tags}
        onSave={(tags) => save({ tags })}
        suggestions={tagSuggestions}
      />

      <label className="mt-3 block text-xs font-semibold uppercase tracking-wide text-slate-400">
        Start time
      </label>
      <input
        type="datetime-local"
        value={toLocalInput(session.started_at)}
        onChange={(e) => {
          const v = e.target.value
          if (v) save({ started_at: new Date(v).toISOString() })
        }}
        className="mt-1 w-full rounded-lg bg-slate-800 px-2.5 py-2 text-sm outline-none focus:ring-1 focus:ring-amber-500"
      />
    </Card>
  )
}

// End-of-workout self-report prompt. All ratings are optional — "Skip" finishes
// without them; picking a number on any scale and tapping Finish records it.
function FinishSheet({
  open,
  pending,
  onClose,
  onFinish,
}: {
  open: boolean
  pending: boolean
  onClose: () => void
  onFinish: (ratings?: {
    energy_level?: number
    workout_intensity?: number
    challenge_level?: number
  }) => void
}) {
  const [energy, setEnergy] = useState<number | null>(null)
  const [intensity, setIntensity] = useState<number | null>(null)
  const [challenge, setChallenge] = useState<number | null>(null)

  const finish = () => {
    const ratings: { energy_level?: number; workout_intensity?: number; challenge_level?: number } = {}
    if (energy != null) ratings.energy_level = energy
    if (intensity != null) ratings.workout_intensity = intensity
    if (challenge != null) ratings.challenge_level = challenge
    onFinish(Object.keys(ratings).length ? ratings : undefined)
  }

  return (
    <Sheet open={open} onClose={onClose} title="Finish workout">
      <div className="space-y-5">
        <RatingScale label="Energy level" hint="How did your body feel?" value={energy} onChange={setEnergy} />
        <RatingScale
          label="Workout intensity"
          hint="How hard was this session?"
          value={intensity}
          onChange={setIntensity}
        />
        <RatingScale
          label="Workout challenge"
          hint="Was this appropriately challenging for your level?"
          value={challenge}
          onChange={setChallenge}
        />
        <div className="flex gap-2 pt-1">
          <Button className="flex-1" onClick={finish} disabled={pending}>
            {pending ? 'Finishing…' : 'Finish'}
          </Button>
          <Button variant="secondary" onClick={() => onFinish(undefined)} disabled={pending}>
            Skip
          </Button>
        </div>
      </div>
    </Sheet>
  )
}

// ISO timestamp -> value for a <input type="datetime-local"> (local wall time,
// minute precision, no timezone suffix).
function toLocalInput(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function Elapsed({ start }: { start: string }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const secs = Math.max(0, Math.floor((now - new Date(start).getTime()) / 1000))
  return <div className="text-sm text-slate-400">{fmtClock(secs)} elapsed</div>
}
