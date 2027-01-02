import { type FocusEvent, useEffect, useState } from 'react'
import { api, type SetEntry } from '../../lib/api'
import { changeSetOfflineFirst, deleteWithWaiting } from '../../lib/setSync'
import { isChange } from '../../lib/setQueue'
import { unlockAudioForTimers } from '../../lib/timer'
import { withWriteFailure } from '../../lib/writeFailure'
import type { RunTimer } from './ActiveWorkout'
import type { Cols } from './ExerciseBlock'

// Select-all on focus so tapping a number field overwrites the value instead of
// forcing the user to clear it first.
export const selectOnFocus = (e: FocusEvent<HTMLInputElement>) => e.currentTarget.select()

function SetNumButton({
  sessionId,
  seId,
  set,
  onChanged,
}: {
  sessionId: number
  seId: number
  set: SetEntry
  onChanged: () => void
}) {
  return (
    <button
      onClick={async () => {
        const ok = await withWriteFailure('toggle warm-up', () =>
          changeSetOfflineFirst(sessionId, seId, set.id, { is_warmup: !set.is_warmup }),
        )
        if (ok) onChanged()
      }}
      className={`h-7 w-7 rounded-md text-xs font-bold ${
        set.is_warmup ? 'bg-amber-600/40 text-amber-200' : 'bg-slate-700 text-slate-300'
      }`}
      title="Toggle warm-up"
    >
      {set.is_warmup ? 'W' : set.set_number}
    </button>
  )
}

function DeleteSetButton({
  sessionId,
  seId,
  setId,
  onChanged,
}: {
  sessionId: number
  seId: number
  setId: number
  onChanged: () => void
}) {
  return (
    <button
      className="text-slate-600 hover:text-red-400"
      onClick={async () => {
        const ok = await withWriteFailure('delete that set', () =>
          deleteWithWaiting(
            () => api.deleteSet(sessionId, seId, setId),
            (entry) => isChange(entry) && entry.setId === setId,
          ),
        )
        if (ok) onChanged()
      }}
    >
      ✕
    </button>
  )
}

// A single set row whose visible inputs follow the exercise's column toggles:
// optional weight, optional reps, and an optional hold timer (a duration field
// plus a ▶ that counts the hold down, logs it, then auto-starts rest). ✓ marks
// the set done and — when the rest timer is enabled — kicks off the rest bar.
export default function SetRow({
  sessionId,
  seId,
  set,
  cols,
  template,
  holdDefault,
  restSecs,
  restEnabled,
  runTimer,
  onCascade,
  ping,
  onChanged,
}: {
  sessionId: number
  seId: number
  set: SetEntry
  cols: Cols
  template: string
  holdDefault: number
  restSecs: number
  restEnabled: boolean
  runTimer: RunTimer
  onCascade: (
    afterSetNumber: number,
    patch: { weight?: number; reps?: number; duration_seconds?: number },
  ) => void
  ping: () => void
  onChanged: () => void
}) {
  const [weight, setWeight] = useState(set.weight?.toString() ?? '')
  const [reps, setReps] = useState(set.reps?.toString() ?? '')
  const [dur, setDur] = useState((set.duration_seconds ?? holdDefault).toString())
  // Re-sync the displayed value when the row's set changes underneath us — e.g.
  // an earlier set's edit cascaded a new weight/reps/hold down into this row.
  useEffect(() => setWeight(set.weight?.toString() ?? ''), [set.weight])
  useEffect(() => setReps(set.reps?.toString() ?? ''), [set.reps])
  useEffect(() => setDur((set.duration_seconds ?? holdDefault).toString()), [set.duration_seconds, holdDefault])
  const done = !!set.completed_at
  const seconds = () => (dur === '' ? holdDefault : Number(dur))

  const save = (patch: { weight?: number; reps?: number; duration_seconds?: number }) =>
    changeSetOfflineFirst(sessionId, seId, set.id, patch)

  // Persist a single edited field, then cascade the new value into every later
  // set of this exercise (auto-populate). Only cascades on an actual change.
  async function commitField(
    field: 'weight' | 'reps' | 'duration_seconds',
    value: number | undefined,
    prev: number | null,
  ) {
    if (!(await withWriteFailure('save that value', () => save({ [field]: value })))) return
    if (value !== undefined && value !== prev) onCascade(set.set_number, { [field]: value })
    onChanged()
  }

  // Persist whichever toggled-on fields the row carries, mark the set done, and
  // start the rest countdown beneath this row. `silent` suppresses the set-done
  // ping when the completion was itself triggered by a hold timer finishing
  // (which already fired its own alert).
  async function markDone(nowDone: boolean, silent = false) {
    // Resume the shared audio context HERE — synchronously, before the
    // `await` below — so the rest timer's later, gesture-less completion
    // beep isn't silently suspended (iOS Safari/PWA autoplay policy).
    if (nowDone) unlockAudioForTimers()
    const patch: {
      done: boolean
      weight?: number
      reps?: number
      duration_seconds?: number
    } = { done: nowDone }
    if (cols.weight) patch.weight = weight === '' ? undefined : Number(weight)
    if (cols.reps) patch.reps = reps === '' ? undefined : Number(reps)
    if (cols.timer) patch.duration_seconds = seconds()
    // The set is done once the phone or the server has it. Never ping or start
    // the rest countdown for a set that is in neither; a confirmation beep over
    // a discarded write is worse than silence.
    const ok = await withWriteFailure(
      nowDone ? 'log that set' : 'un-tick that set',
      () => changeSetOfflineFirst(sessionId, seId, set.id, patch),
    )
    if (!ok) return
    if (nowDone) {
      if (!silent) ping() // audible + haptic confirmation that the set was logged
      if (restEnabled) runTimer('rest', seId, set.id, restSecs)
    }
    onChanged()
  }

  // ▶ : count the hold down, then log it done and roll into rest.
  function startHold() {
    unlockAudioForTimers() // same gesture-unlock, for the hold's own completion beep
    runTimer('hold', seId, set.id, seconds(), () => {
      markDone(true, true) // hold timer already pinged at zero
    })
  }

  const cell = `w-full min-w-0 rounded-lg px-2 py-2 text-center outline-none focus:ring-1 focus:ring-amber-500 ${
    done ? 'bg-emerald-900/30 text-slate-300' : 'bg-slate-800'
  }`

  return (
    <div
      className={`grid items-center gap-2 rounded-lg ${done ? 'bg-emerald-900/10' : ''}`}
      style={{ gridTemplateColumns: template }}
    >
      <SetNumButton sessionId={sessionId} seId={seId} set={set} onChanged={onChanged} />
      {cols.weight && (
        <input
          type="number"
          inputMode="decimal"
          value={weight}
          onFocus={selectOnFocus}
          onChange={(e) => setWeight(e.target.value)}
          onBlur={() =>
            commitField('weight', weight === '' ? undefined : Number(weight), set.weight)
          }
          className={cell}
        />
      )}
      {cols.reps && (
        <input
          type="number"
          inputMode="numeric"
          value={reps}
          onFocus={selectOnFocus}
          onChange={(e) => setReps(e.target.value)}
          onBlur={() => commitField('reps', reps === '' ? undefined : Number(reps), set.reps)}
          className={cell}
        />
      )}
      {cols.timer && (
        <>
          <input
            type="number"
            inputMode="numeric"
            value={dur}
            onFocus={selectOnFocus}
            onChange={(e) => setDur(e.target.value)}
            onBlur={() => commitField('duration_seconds', seconds(), set.duration_seconds)}
            className={cell}
          />
          <button
            onClick={startHold}
            title="Start hold"
            className="h-7 w-7 rounded-md bg-sky-600 text-sm font-bold text-slate-950"
          >
            ▶
          </button>
        </>
      )}
      <button
        onClick={() => markDone(!done)}
        title="Mark done"
        className={`h-7 w-7 rounded-md text-sm font-bold ${
          done ? 'bg-emerald-500 text-slate-950' : 'bg-slate-700 text-slate-400'
        }`}
      >
        ✓
      </button>
      <DeleteSetButton sessionId={sessionId} seId={seId} setId={set.id} onChanged={onChanged} />
    </div>
  )
}
