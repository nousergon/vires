import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Objective } from '../../lib/api'
import { withWriteFailure } from '../../lib/writeFailure'

export function GeneralObjectivesSection({
  onEdit,
}: {
  onEdit: (id?: number, date?: string, kind?: 'dated' | 'open_ended') => void
}) {
  const qc = useQueryClient()
  const { data: all = [] } = useQuery({ queryKey: ['objectives'], queryFn: api.listObjectives })
  const standing = all.filter((o) => o.kind === 'open_ended')

  const milestoneCount = (id: number) => all.filter((o) => o.parent_objective_id === id).length

  async function remove(o: Objective) {
    if (!confirm(`Delete "${o.name}"? Its plans + history stay.`)) return
    if (!(await withWriteFailure('delete that objective', () => api.deleteObjective(o.id)))) return
    qc.invalidateQueries({ queryKey: ['active-objective'] })
    qc.invalidateQueries({ queryKey: ['objectives'] })
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          General objectives
        </h2>
        <button
          className="text-sm text-amber-300 hover:text-amber-200"
          onClick={() => onEdit(undefined, undefined, 'open_ended')}
        >
          + Add
        </button>
      </div>
      <p className="mb-2 text-xs text-slate-500">
        Standing goals with no target date — e.g. "build a bigger squat." The coach
        falls back to one of these as its focus when nothing dated is closer.
      </p>

      {standing.length === 0 ? (
        <button
          onClick={() => onEdit(undefined, undefined, 'open_ended')}
          className="block w-full rounded-xl border border-dashed border-slate-700 p-3 text-left text-sm text-slate-400 hover:bg-slate-800/40"
        >
          Add a standing goal — no date required.
        </button>
      ) : (
        <div className="space-y-2">
          {standing.map((o) => {
            const ms = milestoneCount(o.id)
            return (
              <div key={o.id} className="rounded-xl border border-slate-800 bg-slate-800/40 p-3">
                <div className="flex items-start justify-between gap-2">
                  <button onClick={() => onEdit(o.id)} className="block min-w-0 flex-1 text-left">
                    <div className="truncate text-sm font-semibold text-slate-100">{o.name}</div>
                    <div className="mt-0.5 text-xs text-slate-400">
                      {o.sport && `${o.sport}`}
                      {ms > 0 && ` · ${ms} milestone${ms === 1 ? '' : 's'}`}
                    </div>
                  </button>
                  <button
                    className="shrink-0 text-slate-600 hover:text-red-400"
                    onClick={() => remove(o)}
                    aria-label={`Delete ${o.name}`}
                  >
                    ✕
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// --------------------------------------------------------------------------- //
export function ProgramsSection({
  onModify,
  onChanged,
  compact = false,
}: {
  onModify: (p: { id: number; name: string }) => void
  onChanged: () => void
  compact?: boolean
}) {
  const { data: programs = [] } = useQuery({ queryKey: ['programs'], queryFn: api.listPrograms })
  const active = programs.filter((p) => p.status === 'active')
  if (active.length === 0) return null

  async function remove(id: number) {
    if (!confirm('Delete this program? Completed workouts stay in your history.')) return
    if (!(await withWriteFailure('delete that program', () => api.deleteProgram(id)))) return
    onChanged()
  }

  return (
    <div className="mt-6">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">Programs</h2>
      <div className="space-y-2">
        {active.map((p) => (
          <div key={p.id} className="rounded-xl border border-slate-800 bg-slate-800/40 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-semibold text-slate-100">{p.name}</div>
                <div className="text-xs text-slate-400">
                  {p.completed_count}/{p.planned_count} done
                  {p.end_date && ` · ends ${p.end_date}`}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-amber-300 hover:bg-slate-800"
                  onClick={() => onModify({ id: p.id, name: p.name })}
                >
                  Modify
                </button>
                <button className="text-slate-600 hover:text-red-400" onClick={() => remove(p.id)} aria-label="Delete">
                  ✕
                </button>
              </div>
            </div>
            {p.coach_summary && !compact && (
              <p className="mt-2 border-t border-slate-800 pt-2 text-xs leading-relaxed text-slate-300">
                {p.coach_summary}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
