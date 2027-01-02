import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { api, type SessionExercise, type WorkoutSession } from '../../lib/api'
import { useCountdown, fmtClock, firePing } from '../../lib/timer'
import { WAITING_SETS } from '../WaitingSets'
import { changeSetOfflineFirst, deleteWithWaiting, logSetOfflineFirst } from '../../lib/setSync'
import { withWriteFailure } from '../../lib/writeFailure'
import { useSettings } from '../../lib/useSettings'
import { Card } from '../ui'
import ReplaceExerciseSheet from '../ReplaceExerciseSheet'
import PlateCalculatorSheet from '../PlateCalculatorSheet'
import type { RunTimer, TimerCtx } from './ActiveWorkout'
import SetRow, { selectOnFocus } from './SetRow'
import InlineTimerBar from './InlineTimerBar'

// A boolean preference remembered per session exercise in localStorage (so a
// choice on one move doesn't affect the others). `null` storage falls back to
// the provided default; "0" means explicitly off.
function useFlag(key: string, dflt: boolean): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => {
    const raw = localStorage.getItem(key)
    return raw == null ? dflt : raw !== '0'
  })
  const set = (v: boolean) => {
    localStorage.setItem(key, v ? '1' : '0')
    setOn(v)
  }
  return [on, set]
}

// Which input columns a set row shows. Independent per exercise; defaults derive
// from whether the exercise is timed (a hold) — a timed move starts as
// timer-only, a normal move as weight + reps — but each can be toggled freely so
// e.g. a weighted plank can show weight + timer.
export interface Cols {
  weight: boolean
  reps: boolean
  timer: boolean
}

// CSS grid track template shared by an exercise's header row and its set rows so
// the two always line up. Built from the enabled columns: Set# · [weight] ·
// [reps] · [hold-secs ▶] · ✓ · ✕.
function gridTemplate(cols: Cols): string {
  const tracks = ['2rem']
  if (cols.weight) tracks.push('minmax(0,1fr)')
  if (cols.reps) tracks.push('minmax(0,1fr)')
  if (cols.timer) tracks.push('minmax(0,1fr)', '2rem')
  tracks.push('2rem', '1.5rem')
  return tracks.join(' ')
}

// Small segmented toggle for a set-row column (weight / reps / timer).
function ColToggle({ label, on, onToggle }: { label: string; on: boolean; onToggle: (v: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onToggle(!on)}
      className={`rounded-full border px-2.5 py-0.5 text-xs ${
        on
          ? 'border-amber-600/60 bg-amber-900/30 text-amber-200'
          : 'border-slate-700 text-slate-500'
      }`}
    >
      {label}
    </button>
  )
}

// --------------------------------------------------------------------------- //
export default function ExerciseBlock({
  session,
  se,
  timer,
  timerCtx,
  runTimer,
  stopTimer,
  onChanged,
}: {
  session: WorkoutSession
  se: SessionExercise
  timer: ReturnType<typeof useCountdown>
  timerCtx: TimerCtx | null
  runTimer: RunTimer
  stopTimer: () => void
  onChanged: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: se.id,
  })
  const qc = useQueryClient()
  const dragStyle = { transform: CSS.Transform.toString(transform), transition }
  const settings = useSettings()
  const prev = se.previous_performance
  const timed = se.exercise.is_timed
  // Independent per-exercise column toggles; a normal move defaults to
  // weight + reps, a timed move to timer-only, but any combination is allowed.
  const [showWeight, setShowWeight] = useFlag(`vires.col.weight.${se.id}`, !timed)
  const [showReps, setShowReps] = useFlag(`vires.col.reps.${se.id}`, !timed)
  const [showTimer, setShowTimer] = useFlag(`vires.col.timer.${se.id}`, timed)
  const cols: Cols = { weight: showWeight, reps: showReps, timer: showTimer }
  const template = gridTemplate(cols)

  const [restEnabled, setRestEnabled] = useFlag(`vires.restOn.${se.id}`, true)
  // Live rest value: seeded from the persisted rest_seconds but updated the
  // instant the user edits the field, so completing a set right after a change
  // uses the NEW rest (the persisted value + a refetch can lag behind a tap).
  const persistedRest = se.rest_seconds ?? settings.default_rest_seconds
  const [restSecs, setRestSecs] = useState(persistedRest)
  const [restInput, setRestInput] = useState(String(persistedRest))
  const holdSecs = se.target_duration_seconds ?? 60

  const [plateCalcOpen, setPlateCalcOpen] = useState(false)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const lastSetWeight = se.sets[se.sets.length - 1]?.weight
  const plateCalcSeed = lastSetWeight ?? se.target_weight ?? prev?.sets[0]?.weight ?? null

  async function addSet() {
    const idx = se.sets.length
    const ghost = prev?.sets[idx] ?? prev?.sets[prev.sets.length - 1]
    const body: {
      reps?: number | null
      weight?: number | null
      duration_seconds?: number | null
      done: boolean
    } = { done: false }
    // Hidden weight logs as 0 (bodyweight). Seed visible columns from the prior
    // session / routine targets so a new row is a sensible editable target.
    body.weight = showWeight ? (ghost?.weight ?? se.target_weight ?? null) : 0
    if (showReps) body.reps = ghost?.reps ?? se.target_reps ?? null
    if (showTimer) body.duration_seconds = holdSecs
    // It is stored on the phone first. If it can't be sent now, WaitingSets shows it and sends it later.
    const added = await withWriteFailure('add a set', async () => {
      const { queued } = await logSetOfflineFirst(session.id, se.id, body)
      if (queued) void qc.invalidateQueries({ queryKey: WAITING_SETS })
    })
    if (!added)
      return
    onChanged()
  }

  async function saveRest() {
    const secs = restInput === '' ? settings.default_rest_seconds : Number(restInput)
    setRestSecs(secs)
    if (secs !== persistedRest) {
      const ok = await withWriteFailure('save the rest timer', () =>
        api.updateWorkoutExercise(session.id, se.id, { rest_seconds: secs }),
      )
      if (!ok) return
      onChanged()
    }
  }

  // Update all later sets in this exercise to the just-entered value — so
  // filling in set 1's weight/reps/hold auto-populates the sets below it.
  async function cascadeToLater(
    afterSetNumber: number,
    patch: { weight?: number; reps?: number; duration_seconds?: number },
  ) {
    const later = se.sets.filter((s) => s.set_number > afterSetNumber)
    if (later.length === 0) return
    const ok = await withWriteFailure('auto-fill the later sets', () =>
      Promise.all(later.map((s) => changeSetOfflineFirst(session.id, se.id, s.id, patch))),
    )
    if (!ok) return
    onChanged()
  }

  const ping = () => firePing(settings)

  return (
    <div ref={setNodeRef} style={dragStyle} className={isDragging ? 'opacity-50' : undefined}>
    <Card>
      <div className="mb-1 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <button
            className="cursor-grab touch-none px-1 text-slate-500 active:cursor-grabbing"
            title="Drag to reorder"
            aria-label={`Drag to reorder ${se.exercise.name}`}
            {...attributes}
            {...listeners}
          >
            ⠿
          </button>
          <h3 className="font-semibold text-slate-100">{se.exercise.name}</h3>
        </div>
        <div className="flex items-center gap-3">
          <button className="text-xs text-slate-500" onClick={() => setReplaceOpen(true)}>
            replace
          </button>
          <button
            className="text-xs text-slate-500"
            onClick={async () => {
              const ok = await withWriteFailure('remove that exercise', () =>
                deleteWithWaiting(() => api.removeWorkoutExercise(session.id, se.id), (entry) => entry.seId === se.id),
              )
              if (ok) onChanged()
            }}
          >
            remove
          </button>
        </div>
      </div>

      <ReplaceExerciseSheet
        open={replaceOpen}
        onClose={() => setReplaceOpen(false)}
        exercise={se.exercise}
        onReplace={async (ex) => {
          const ok = await withWriteFailure(`replace this with ${ex.name}`, () =>
            deleteWithWaiting(
              () => api.replaceWorkoutExercise(session.id, se.id, ex.id),
              (entry) => entry.seId === se.id,
            ),
          )
          if (ok) onChanged()
        }}
      />

      <PrevHint prev={prev} unit={settings.weight_unit} />

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <ColToggle label="Weight" on={showWeight} onToggle={setShowWeight} />
        <ColToggle label="Reps" on={showReps} onToggle={setShowReps} />
        <ColToggle label="Timer" on={showTimer} onToggle={setShowTimer} />
        {showWeight && (
          <button
            className="rounded-full bg-slate-800 px-2.5 py-1 text-xs text-slate-300"
            onClick={() => setPlateCalcOpen(true)}
            title="Plate calculator"
          >
            🏋 Plates
          </button>
        )}
      </div>
      <PlateCalculatorSheet
        open={plateCalcOpen}
        onClose={() => setPlateCalcOpen(false)}
        unit={settings.weight_unit}
        initialWeight={plateCalcSeed}
      />

      <label className="mt-1.5 flex items-center gap-2 text-xs text-slate-400">
        <input
          type="checkbox"
          checked={restEnabled}
          onChange={(e) => setRestEnabled(e.target.checked)}
          className="h-3.5 w-3.5 accent-amber-500"
        />
        Rest timer
        <input
          type="number"
          inputMode="numeric"
          value={restInput}
          disabled={!restEnabled}
          onFocus={selectOnFocus}
          onChange={(e) => {
            setRestInput(e.target.value)
            const n = Number(e.target.value)
            if (e.target.value !== '' && n > 0) setRestSecs(n) // keep the live value current
          }}
          onBlur={saveRest}
          className="w-14 rounded bg-slate-800 px-1.5 py-0.5 text-center outline-none focus:ring-1 focus:ring-amber-500 disabled:opacity-40"
        />
        <span>s</span>
      </label>

      <div className="mt-2 space-y-1.5">
        <div
          className="grid gap-2 px-1 text-xs uppercase text-slate-500"
          style={{ gridTemplateColumns: template }}
        >
          <span>Set</span>
          {showWeight && <span>{settings.weight_unit}</span>}
          {showReps && <span>Reps</span>}
          {showTimer && (
            <>
              <span>Hold (s)</span>
              <span className="text-center">▶</span>
            </>
          )}
          <span className="text-center">✓</span>
          <span />
        </div>
        {se.sets.map((s) => (
          <div key={s.id}>
            <SetRow
              sessionId={session.id}
              seId={se.id}
              set={s}
              cols={cols}
              template={template}
              holdDefault={holdSecs}
              restSecs={restSecs}
              restEnabled={restEnabled}
              runTimer={runTimer}
              onCascade={cascadeToLater}
              ping={ping}
              onChanged={onChanged}
            />
            {timerCtx?.seId === se.id && timerCtx.setId === s.id && (
              <InlineTimerBar
                timer={timer}
                kind={timerCtx.kind}
                onAdd={() => timer.addSeconds(30)}
                onSub={() => timer.addSeconds(-30)}
                onSkip={stopTimer}
                onFinish={() => timer.finish()}
              />
            )}
          </div>
        ))}
      </div>

      <button
        onClick={addSet}
        className="mt-2 w-full rounded-lg border border-slate-700 py-2 text-sm text-slate-300 hover:bg-slate-800"
      >
        + Add set
      </button>
    </Card>
    </div>
  )
}

function PrevHint({
  prev,
  unit,
}: {
  prev: SessionExercise['previous_performance']
  unit: string
}) {
  if (!prev || prev.sets.length === 0) return null
  const summary = prev.sets
    .filter((s) => !s.is_warmup)
    .map((s) =>
      s.duration_seconds != null ? fmtClock(s.duration_seconds) : `${s.weight ?? '—'}${unit}×${s.reps ?? '—'}`,
    )
    .join(', ')
  return (
    <p className="text-xs text-slate-400">
      Last time ({new Date(prev.date).toLocaleDateString()}): {summary || '—'}
    </p>
  )
}
