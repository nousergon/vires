import { useState } from 'react'
import { search, useExercises } from '../lib/exerciseSearch'
import { Button, Card, EmptyState, PageTitle, Spinner } from '../components/ui'
import ExercisePicker from '../components/ExercisePicker'

export default function ExercisesPage() {
  const [q, setQ] = useState('')
  const text = q.trim()
  const [pickerOpen, setPickerOpen] = useState(false)

  const { data, isPending, isError } = useExercises()
  const hits = data ? search(data, text) : []

  return (
    <div>
      <PageTitle right={<Button onClick={() => setPickerOpen(true)}>New</Button>}>Library</PageTitle>

      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search by name or abbreviation…"
        className="w-full rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-base outline-none focus:border-amber-500"
      />

      {isError && !data ? (
        <EmptyState title="Could not load exercises" />
      ) : isPending ? (
        <Spinner />
      ) : text === '' ? (
        <EmptyState title="Search the exercise library" hint="e.g. “RDL”, “overhead press”, or “lying leg curl”." />
      ) : hits.length === 0 ? (
        <EmptyState title="No matches" hint="Tap “New” to add it to your library." />
      ) : (
        <div className="mt-3 space-y-2">
          {hits.map((ex) => (
            <Card key={ex.id}>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-100">{ex.name}</span>
                {ex.provenance !== 'canonical' && (
                  <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                    {ex.provenance}
                  </span>
                )}
              </div>
              <div className="mt-0.5 text-xs text-slate-400">
                {[ex.primary_muscles?.join(', '), ex.equipment, ex.mechanic]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              {ex.aliases.length > 0 && (
                <div className="mt-1 text-xs text-slate-500">aka {ex.aliases.join(', ')}</div>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Reuse the picker purely to add to the catalog (selection is a no-op here). */}
      <ExercisePicker open={pickerOpen} onClose={() => setPickerOpen(false)} onSelect={() => {}} />
    </div>
  )
}
