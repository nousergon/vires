import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type CalendarEntry, type PendingAilmentCheckIn } from '../../lib/api'
import { isoDate } from '../../lib/calendar'
import { withWriteFailure } from '../../lib/writeFailure'
import { EmptyState, Sheet } from '../ui'
import { AilmentCheckInForm } from '../AilmentsPanel'
import { CoachWorkoutSheet } from './CoachWorkoutSheet'
import { PlannedCard } from './PlannedCard'

const startAction = 'start that workout'

// --------------------------------------------------------------------------- //
export function DaySheet({
  date,
  entries,
  onClose,
  onChanged,
  onStarted,
  onEditActivity,
  onOpenSession,
  onAddActivity,
  onAddObjective,
  onEditObjective,
  onAddAilment,
}: {
  date: Date | null
  entries: CalendarEntry[]
  onClose: () => void
  onChanged: () => void
  onStarted: (sessionId: number) => void
  onEditActivity: (e: CalendarEntry) => void
  onOpenSession: (sessionId: number) => void
  onAddActivity: () => void
  onAddObjective: () => void
  onEditObjective: (id: number) => void
  onAddAilment: () => void
}) {
  const qc = useQueryClient()
  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: api.listTemplates })
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [checkInGate, setCheckInGate] = useState<{
    pending: PendingAilmentCheckIn[]
    plannedId: number
  } | null>(null)
  const day = date && isoDate(date)
  const today = isoDate(new Date())
  const canAsk = day && day >= today
  const title = date
    ? date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
    : ''

  async function doStart(plannedId: number) {
    setBusy(true)
    try {
      const ws = await api.startPlanned(plannedId)
      onStarted(ws.id)
    } finally {
      setBusy(false)
    }
  }

  async function start(plannedId: number) {
    const pending = await api.pendingAilmentCheckIns(isoDate(new Date()))
    if (pending.length > 0) {
      setCheckInGate({ pending, plannedId })
      return
    }
    await doStart(plannedId)
  }

  async function remove(plannedId: number) {
    setBusy(true)
    try {
      await api.deletePlanned(plannedId)
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  async function schedule(templateId: number) {
    if (!date) return
    setBusy(true)
    try {
      await api.createPlanned({ scheduled_date: isoDate(date), template_id: templateId })
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  async function removeObjective(e: CalendarEntry) {
    const label = e.objective_name ?? e.name ?? 'this objective'
    if (!confirm(`Delete "${label}"? Its plans + history stay; any training milestones become standalone objectives.`))
      return
    setBusy(true)
    try {
      await api.deleteObjective(e.id)
      qc.invalidateQueries({ queryKey: ['objectives'] })
      qc.invalidateQueries({ queryKey: ['active-objective'] })
      onChanged()
    } finally {
      setBusy(false)
    }
  }

  const planned = entries.filter((e) => e.kind === 'planned')
  const sessions = entries.filter((e) => e.kind === 'session' && e.session_type !== 'activity')
  // Activities — logged OR upcoming/planned/recurring (formerly a separate
  // athletic-calendar event) — same 'session' kind, split out from strength
  // sessions above purely for a distinct chip style, not a distinct concept.
  const activities = entries.filter((e) => e.kind === 'session' && e.session_type === 'activity')
  // One objective chip per objective on this day: a peak/event marker wins over a
  // bare block day (a day can be both — the peak day of a block).
  const objectiveById = new Map<number, CalendarEntry>()
  for (const e of entries) {
    if (e.kind !== 'objective' && e.kind !== 'objective_block') continue
    const prev = objectiveById.get(e.id)
    if (!prev || e.kind === 'objective') objectiveById.set(e.id, e)
  }
  const objectives = [...objectiveById.values()]
  const ailments = entries.filter((e) => e.kind === 'ailment')

  const objectiveLabel = (e: CalendarEntry) =>
    e.kind === 'objective'
      ? e.status === 'peak'
        ? '🎯 peak / target day'
        : '🎯 event day'
      : '🏋 training block'

  return (
    <>
      <Sheet open={!!date && !asking} onClose={onClose} title={title}>
      <div className="space-y-4">
        {entries.length === 0 && (
          <EmptyState title="Nothing scheduled" hint="Schedule a routine below or ask the Coach." />
        )}

        {objectives.map((e) => (
          <div
            key={`o${e.id}`}
            className="flex items-start justify-between gap-2 rounded-xl border border-fuchsia-700/40 bg-fuchsia-900/15 p-3"
          >
            <button onClick={() => onEditObjective(e.id)} className="block min-w-0 flex-1 text-left">
              <div className="truncate text-sm font-semibold text-fuchsia-200">
                {e.objective_name ?? e.name}
              </div>
              <div className="mt-0.5 text-xs text-fuchsia-300/80">{objectiveLabel(e)}</div>
            </button>
            <button
              className="shrink-0 text-slate-600 hover:text-red-400"
              onClick={() => withWriteFailure('delete that objective', () => removeObjective(e))}
              disabled={busy}
              aria-label={`Delete ${e.objective_name ?? e.name}`}
            >
              ✕
            </button>
          </div>
        ))}

        {/* Activities render as MARKER chips (point-in-time, outlined) —
            visually distinct from the filled objective bands above. Covers a
            logged activity AND a future/recurring/objective-anchored one
            (formerly a separate athletic-calendar event) — same chip either
            way, since whether it's planned or happened is just its date vs.
            now. Tapping a virtual (never-materialized) occurrence
            materializes it first (see onEditActivity in PlanPage). */}
        {activities.map((e) => (
          <button
            key={`e${e.id}-${e.date}`}
            onClick={() => onEditActivity(e)}
            className="block w-full rounded-xl border border-sky-700/40 bg-sky-900/10 p-3 text-left"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-sky-200">
              <span className="h-2 w-2 shrink-0 rounded-full border border-sky-400 bg-transparent" />
              <span className="truncate">{e.name || 'Activity'}</span>
            </div>
            <div className="mt-0.5 text-xs text-sky-300/70">
              {e.status === 'completed'
                ? 'logged'
                : e.status === 'upcoming'
                  ? 'upcoming'
                  : 'needs logging'}
            </div>
          </button>
        ))}

        {/* Ailment bands for this day — same rose styling as AilmentsPanel. */}
        {ailments.map((e) => (
          <div key={`a${e.id}`} className="rounded-xl border border-rose-800/40 bg-rose-900/10 p-3">
            <div className="text-sm font-semibold text-rose-100">{e.name}</div>
            <div className="mt-0.5 text-xs text-rose-200/70">{e.status}</div>
          </div>
        ))}

        <div className="flex gap-2">
          <button
            onClick={onAddActivity}
            className="flex-1 rounded-xl border border-dashed border-slate-700 p-2.5 text-center text-xs text-slate-300 hover:bg-slate-800/40"
          >
            🏃 Add activity
          </button>
          <button
            onClick={onAddObjective}
            className="flex-1 rounded-xl border border-dashed border-fuchsia-800/60 p-2.5 text-center text-xs text-fuchsia-300/80 hover:bg-fuchsia-900/10"
          >
            🎯 New objective
          </button>
          <button
            onClick={onAddAilment}
            className="flex-1 rounded-xl border border-dashed border-rose-800/60 p-2.5 text-center text-xs text-rose-300/80 hover:bg-rose-900/10"
          >
            🩹 Add ailment
          </button>
        </div>

        {planned.map((e) => (
          <PlannedCard
            key={`p${e.id}`}
            e={e}
            busy={busy}
            onStart={() => withWriteFailure(startAction, () => start(e.id))}
            onResume={() => e.session_id != null && onStarted(e.session_id)}
            onOpenSession={() => e.session_id != null && onOpenSession(e.session_id)}
            onRemove={() => withWriteFailure('delete that workout', () => remove(e.id))}
          />
        ))}

        {/* Ad-hoc sessions (no fulfilled plan behind them — those are absorbed
            into their PlannedCard above). Tap a completed one to view + tag it
            (pre-workout fuel / energy / intensity); tap an in-progress one to
            resume it. */}
        {sessions.map((e) => (
          <button
            key={`s${e.id}`}
            onClick={() => (e.status === 'in_progress' ? onStarted(e.id) : onOpenSession(e.id))}
            className="block w-full rounded-xl border border-slate-800 bg-slate-800/40 p-3 text-left hover:bg-slate-800/70"
          >
            <div className="font-semibold text-slate-100">{e.name || 'Workout'}</div>
            <div className="text-xs text-slate-400">
              {e.exercise_count} exercises ·{' '}
              {e.status === 'completed' ? (
                <span className="text-emerald-400">logged</span>
              ) : (
                <span className="text-amber-400">in progress</span>
              )}
              <span className="ml-2 text-amber-300">
                {e.status === 'in_progress' ? 'resume →' : 'view / tag →'}
              </span>
            </div>
          </button>
        ))}

        {(templates.length > 0 || canAsk) && (
          <div className="border-t border-slate-800 pt-3">
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Schedule a routine here
            </p>
            <div className="flex flex-wrap gap-2">
              {canAsk && (
                <button
                  onClick={() => setAsking(true)}
                  disabled={busy}
                  className="rounded-lg border border-amber-700 px-3 py-1.5 text-sm text-amber-300 disabled:opacity-40"
                >
                  Ask the coach
                </button>
              )}
              {templates.map((t) => (
                <button
                  key={t.id}
                  onClick={() => withWriteFailure('schedule that workout', () => schedule(t.id))}
                  disabled={busy}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                >
                  + {t.name}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Sheet>
      {asking && day && (
        <CoachWorkoutSheet
          date={day}
          onClose={() => setAsking(false)}
          onChanged={onChanged}
          onStart={start}
        />
      )}
      <Sheet
        open={checkInGate != null}
        onClose={() => setCheckInGate(null)}
        title="Ailment check-in"
      >
        {checkInGate && (
          <AilmentCheckInForm
            pending={checkInGate.pending}
            onCancel={() => setCheckInGate(null)}
            onDone={() => {
              const id = checkInGate.plannedId
              setCheckInGate(null)
              onChanged()
              void withWriteFailure(startAction, () => doStart(id))
            }}
          />
        )}
      </Sheet>
    </>
  )
}
