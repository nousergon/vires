import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type CalendarEntry, type Objective } from '../../lib/api'
import { withWriteFailure } from '../../lib/writeFailure'
import { Button } from '../ui'
import AilmentsPanel from '../AilmentsPanel'
import { GeneralObjectivesSection } from './GoalsAndPrograms'

// --------------------------------------------------------------------------- //
// Agenda: dated objectives (goals the coach peaks TOWARD) + upcoming
// activities (constraints the coach trains AROUND), merged into one
// chronological list. Both are date-anchored and already render as markers
// on the month grid above (fuchsia band/peak for objectives, sky ring badge
// for activities — see CalendarGrid / DaySheet), so this is a discovery list
// over data already on the calendar, not a second source of truth. Standing
// (undated) objectives have no calendar anchor and live on the Status tab
// instead (GeneralObjectivesSection) — scoped OUT here so they aren't listed
// twice. The derived FOCUS objective is always shown in full regardless of
// kind (even if it's a standing goal), since it drives Generate/Regenerate
// plan — that action belongs on the Calendar tab regardless of what's focused.
export function AgendaSection({
  entries,
  onEditObjective,
  onAddObjective,
  onGenerate,
  onEditActivity,
  onAddActivity,
}: {
  entries: CalendarEntry[]
  onEditObjective: (id?: number) => void
  onAddObjective: () => void
  onGenerate: () => void
  onEditActivity: (e: CalendarEntry) => void
  onAddActivity: () => void
}) {
  const qc = useQueryClient()
  const { data: active } = useQuery({
    queryKey: ['active-objective'],
    queryFn: api.activeObjective,
  })
  // All objectives — to count each top-level objective's training milestones.
  const { data: all = [] } = useQuery({ queryKey: ['objectives'], queryFn: api.listObjectives })
  const { data: programs = [] } = useQuery({ queryKey: ['programs'], queryFn: api.listPrograms })

  const focus = active?.objective ?? null
  const hasActivePlan = programs.some((p) => p.status === 'active')
  const milestoneCount = (id: number) => all.filter((o) => o.parent_objective_id === id).length

  const otherDated = (active?.objectives ?? []).filter((o) => o.kind === 'dated' && o.id !== focus?.id)
  const upcoming = entries
    .filter((e) => e.kind === 'session' && e.session_type === 'activity' && e.status === 'upcoming')
    .sort((a, b) => a.date.localeCompare(b.date))

  type Row =
    | { type: 'objective'; date: string; o: Objective }
    | { type: 'activity'; date: string; e: CalendarEntry }
  const rows: Row[] = [
    ...otherDated.map((o): Row => ({ type: 'objective', date: o.target_date ?? '', o })),
    ...upcoming.map((e): Row => ({ type: 'activity', date: e.date, e })),
  ].sort((a, b) => a.date.localeCompare(b.date))

  async function removeObjective(o: Objective) {
    if (
      !confirm(
        `Delete "${o.name}"? Its plans + history stay; any training milestones become standalone objectives.`,
      )
    )
      return
    if (!(await withWriteFailure('delete that objective', () => api.deleteObjective(o.id)))) return
    qc.invalidateQueries({ queryKey: ['active-objective'] })
    qc.invalidateQueries({ queryKey: ['objectives'] })
  }

  return (
    <div className="mt-6">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Agenda</h2>
        <div className="flex gap-3">
          <button className="text-sm text-fuchsia-300 hover:text-fuchsia-200" onClick={onAddObjective}>
            + Objective
          </button>
          <button className="text-sm text-sky-300 hover:text-sky-200" onClick={onAddActivity}>
            + Activity
          </button>
        </div>
      </div>

      {!focus && rows.length === 0 ? (
        <button
          onClick={onAddObjective}
          className="block w-full rounded-xl border border-dashed border-slate-700 p-3 text-left text-sm text-slate-400 hover:bg-slate-800/40"
        >
          Set a goal (e.g. “Climb Baker”) — the coach will periodize a plan toward it. Or add a race,
          trip, or rehab window the coach should train around.
        </button>
      ) : (
        <div className="space-y-2">
          {focus && (
            <div className="rounded-xl border border-amber-700/40 bg-amber-900/15 p-3">
              <div className="flex items-start justify-between gap-2">
                <button onClick={() => onEditObjective(focus.id)} className="block min-w-0 flex-1 text-left">
                  <div className="flex items-center gap-2 text-sm font-semibold text-amber-200">
                    <span>🎯</span>
                    <span className="truncate">{focus.name}</span>
                    <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-amber-300">
                      Focus
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    {focus.kind === 'dated' && focus.target_date
                      ? objectiveDateLabel(focus.target_date, focus.event_end_date)
                      : 'open-ended'}
                    {focus.sport && ` · ${focus.sport}`}
                    {milestoneCount(focus.id) > 0 &&
                      ` · ${milestoneCount(focus.id)} milestone${milestoneCount(focus.id) === 1 ? '' : 's'}`}
                  </div>
                </button>
                <button
                  className="shrink-0 text-slate-600 hover:text-red-400"
                  onClick={() => removeObjective(focus)}
                  aria-label={`Delete ${focus.name}`}
                >
                  ✕
                </button>
              </div>

              {(active?.constraints.length ?? 0) > 0 && (
                <div className="mt-1 text-xs text-slate-400">
                  Training around: {active!.constraints.map((c) => c.label).join(', ')}
                </div>
              )}

              {active?.active_program?.coach_summary && (
                <div className="mt-2 rounded-lg border border-slate-700/60 bg-slate-800/40 p-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                    Coach&apos;s strategy
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-slate-300">
                    {active.active_program.coach_summary}
                  </p>
                </div>
              )}

              <Button className="mt-3 w-full" onClick={onGenerate}>
                {hasActivePlan ? '✨ Regenerate plan' : '✨ Generate plan'}
              </Button>
              <p className="mt-1.5 text-center text-[11px] text-slate-500">
                The coach builds &amp; periodizes a plan toward your focus objective.
              </p>
            </div>
          )}

          {rows.map((r) =>
            r.type === 'objective' ? (
              <div
                key={`o${r.o.id}`}
                className="flex items-start justify-between gap-2 rounded-xl border border-fuchsia-700/40 bg-fuchsia-900/10 p-3"
              >
                <button
                  onClick={() => onEditObjective(r.o.id)}
                  className="block min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-fuchsia-200">
                    <span>📌</span>
                    <span className="truncate">{r.o.name}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-fuchsia-300/70">
                    {r.o.target_date ? objectiveDateLabel(r.o.target_date, r.o.event_end_date) : ''}
                    {r.o.sport && ` · ${r.o.sport}`}
                    {milestoneCount(r.o.id) > 0 &&
                      ` · ${milestoneCount(r.o.id)} milestone${milestoneCount(r.o.id) === 1 ? '' : 's'}`}
                  </div>
                </button>
                <button
                  className="shrink-0 text-slate-600 hover:text-red-400"
                  onClick={() => removeObjective(r.o)}
                  aria-label={`Delete ${r.o.name}`}
                >
                  ✕
                </button>
              </div>
            ) : (
              <button
                key={`e${r.e.id}-${r.e.date}`}
                onClick={() => onEditActivity(r.e)}
                className="flex w-full items-center justify-between gap-2 rounded-xl border border-sky-700/40 bg-sky-900/15 p-3 text-left"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-semibold text-sky-200">
                    <span>📍</span>
                    <span className="truncate">{r.e.name}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-sky-300/70">{r.e.date}</div>
                </div>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  )
}

function objectiveDateLabel(iso: string, eventEnd?: string | null): string {
  const d = new Date(iso + 'T00:00:00')
  const fmt = (x: Date) =>
    x.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  const weeks = Math.max(0, Math.round((d.getTime() - Date.now()) / (7 * 864e5)))
  const range = eventEnd ? `${fmt(d)} – ${fmt(new Date(eventEnd + 'T00:00:00'))}` : fmt(d)
  return `${range} · ~${weeks} wk${weeks === 1 ? '' : 's'} out`
}

// --------------------------------------------------------------------------- //
// Status tab: ailments + standing (non-dated) objectives — context the coach
// factors in but that has no calendar anchor of its own (dated objectives +
// their bands stay on the Calendar tab, where they're spatially meaningful).
export function StatusView({
  onAddAilment,
  onChanged,
  onEditObjective,
}: {
  onAddAilment: () => void
  onChanged: () => void
  onEditObjective: (id?: number, date?: string, kind?: 'dated' | 'open_ended') => void
}) {
  return (
    <div className="space-y-6">
      <AilmentsPanel onAdd={onAddAilment} onChanged={onChanged} />
      <GeneralObjectivesSection onEdit={onEditObjective} />
    </div>
  )
}
