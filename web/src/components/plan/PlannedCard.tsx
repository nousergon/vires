import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, type CalendarEntry, type PlannedExercise } from '../../lib/api'
import { useSettings } from '../../lib/useSettings'
import { Button } from '../ui'

// --------------------------------------------------------------------------- //
// A planned day in the DaySheet: tap the header to review the prescribed routine
// (exercises + sets×reps×weight) without starting it; "Start workout" is separate.
export function PlannedCard({
  e,
  busy,
  onStart,
  onResume,
  onOpenSession,
  onRemove,
}: {
  e: CalendarEntry
  busy: boolean
  onStart: () => void
  onResume: () => void
  onOpenSession: () => void
  onRemove: () => void
}) {
  const [open, setOpen] = useState(false)
  const unit = useSettings().weight_unit
  const { data: detail, isLoading } = useQuery({
    queryKey: ['planned', e.id],
    queryFn: () => api.getPlanned(e.id),
    enabled: open,
  })
  // The entry's status is the linked session's LIVE status (the calendar
  // absorbs a fulfilled session into this one entry), so a started-but-
  // unfinished routine shows in_progress here, not a premature 'completed'.
  const done = e.status === 'completed'
  const inProgress = e.status === 'in_progress'

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-800/40 p-3">
      <div className="flex items-start justify-between gap-2">
        <button
          className="min-w-0 flex-1 text-left"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          <div className="flex items-center gap-1.5 font-semibold text-slate-100">
            <span className={`text-slate-500 transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
            <span className="truncate">{e.name || 'Workout'}</span>
          </div>
          <div className="ml-4 text-xs text-slate-400">
            {e.exercise_count} exercises · {e.status.replace('_', ' ')} ·{' '}
            <span className="text-amber-300">{open ? 'hide' : 'view routine'}</span>
          </div>
        </button>
        <button
          className="text-slate-600 hover:text-red-400"
          onClick={onRemove}
          disabled={busy}
          aria-label="Delete"
        >
          ✕
        </button>
      </div>

      {open && (
        <div className="mt-2 border-t border-slate-800 pt-2">
          {isLoading || !detail ? (
            <p className="text-xs text-slate-500">Loading…</p>
          ) : detail.exercises.length === 0 ? (
            <p className="text-xs text-slate-500">No exercises in this routine.</p>
          ) : (
            <ul className="space-y-1 text-sm">
              {detail.exercises.map((pe) => (
                <li key={pe.id} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate text-slate-200">{pe.exercise.name}</span>
                  <span className="shrink-0 text-slate-400">{prescriptionLine(pe, unit)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {inProgress ? (
        <Button className="mt-3 w-full" onClick={onResume} disabled={busy}>
          Resume workout
        </Button>
      ) : !done ? (
        <Button className="mt-3 w-full" onClick={onStart} disabled={busy}>
          Start workout
        </Button>
      ) : (
        <button
          className="mt-2 block w-full text-left text-xs text-emerald-400"
          onClick={onOpenSession}
        >
          Completed ✓ <span className="ml-1 text-amber-300">view / tag →</span>
        </button>
      )}
    </div>
  )
}

function prescriptionLine(pe: PlannedExercise, unit: string): string {
  const sets = pe.target_sets ?? '?'
  if (pe.target_duration_seconds) return `${sets}×${pe.target_duration_seconds}s`
  const reps = pe.target_reps ?? '?'
  const w = pe.target_weight != null ? ` @ ${pe.target_weight}${unit}` : ''
  return `${sets}×${reps}${w}`
}
