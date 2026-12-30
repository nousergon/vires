import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { exercisesKey, search, useExercises } from '../lib/exerciseSearch'
import { api, type Exercise, type ExerciseBrief, type ExerciseSuggestion } from '../lib/api'
import { reportWriteFailure } from '../lib/writeFailure'
import { Sheet, Spinner } from './ui'

// Swap an in-progress exercise for a similar one in a single tap. Opens on a
// ranked list of substitutes (movement-pattern + target-muscle matches from
// the backend) so the common case — "give me something like this" — is one
// tap, with a search box to fall back to any exercise. Replacing keeps the
// move's slot in the sequence, so there's no remove + re-add + drag-back.
export default function ReplaceExerciseSheet({
  open,
  onClose,
  exercise,
  onReplace,
}: {
  open: boolean
  onClose: () => void
  exercise: ExerciseBrief
  onReplace: (ex: ExerciseBrief) => void
}) {
  const [q, setQ] = useState('')
  const text = q.trim()
  const [creating, setCreating] = useState(false)
  const qc = useQueryClient()

  // Reset the search box each time the sheet re-opens.
  useEffect(() => {
    if (open) {
      setQ('')
    }
  }, [open])

  const { data: suggestions = [], isLoading } = useQuery({
    queryKey: ['similarExercises', exercise.id],
    queryFn: () => api.similarExercises(exercise.id),
    enabled: open,
  })

  const { data, isPending, isError } = useExercises(open)
  const hits = data ? search(data, text).slice(0, 6) : []

  function pick(ex: ExerciseBrief) {
    onReplace(ex)
    onClose()
  }

  const brief = (ex: Exercise): ExerciseBrief => ({
    id: ex.id,
    name: ex.name,
    primary_muscles: ex.primary_muscles,
    equipment: ex.equipment,
    is_timed: ex.is_timed,
    movement_pattern: ex.movement_pattern,
  })

  async function createAndUse() {
    const name = text
    setCreating(true)
    try {
      const res = await api.createExercise({ name, force: false })
      const chosen = res.created && res.exercise ? res.exercise : res.duplicate_of
      if (!chosen) {
        reportWriteFailure('add exercise', new Error('the server returned no exercise'))
        return
      }
      qc.invalidateQueries({ queryKey: exercisesKey })
      pick(brief(chosen))
    } catch {
      reportWriteFailure('add exercise', new Error('ReplaceExerciseSheet.createAndUse'))
    } finally {
      setCreating(false)
    }
  }

  const searching = text.length > 0
  const results = hits.filter((ex) => ex.id !== exercise.id)
  // An exact name match means it already exists; offering "add it" there would
  // only produce the server's duplicate prompt.
  const exactMatch = hits.some((ex) => ex.name.toLowerCase() === text.toLowerCase())

  return (
    <Sheet open={open} onClose={onClose} title={`Replace ${exercise.name}`}>
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Or search for any exercise…"
        // type="search" plus these: without them iOS Safari cannot classify the
        // field and shows its AutoFill accessory bar (passwords / credit cards
        // / contacts) over the results list — which reads as the app asking for
        // credentials. Autocorrect and auto-capitalisation are wrong for
        // exercise names anyway ("RDL", "3/4 sit-up").
        type="search"
        name="exercise-search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        className="w-full rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-base outline-none focus:border-amber-500"
      />

      {searching ? (
        <>
          {isPending && <Spinner />}
          {isError && !data && <p>Could not load exercises</p>}
          {text && data && hits.length === 0 && <p>No matches</p>}
          <ul className="mt-3 space-y-1">
            {results.map((ex) => (
              <li key={ex.id}>
                <button
                  onClick={() => pick(ex)}
                  className="w-full rounded-xl px-3 py-3 text-left hover:bg-slate-800"
                >
                  <div className="font-medium text-slate-100">{ex.name}</div>
                  <div className="text-xs text-slate-400">
                    {[ex.primary_muscles?.join(', '), ex.equipment]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </button>
              </li>
            ))}
          </ul>
          {data && !exactMatch && (
            <button
              disabled={creating}
              onClick={createAndUse}
              className="mt-3 w-full rounded-xl border border-dashed border-slate-600 px-3 py-3 text-left text-slate-300 hover:bg-slate-800 disabled:opacity-40"
            >
              ➕ Add <span className="font-semibold">“{text}”</span> and use it here
            </button>
          )}
        </>
      ) : (
        <>
          <div className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">
            Similar exercises
          </div>
          {isLoading ? (
            <Spinner />
          ) : suggestions.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-400">
              No similar exercises — search above to pick a replacement.
            </p>
          ) : (
            <ul className="space-y-1">
              {suggestions.map((s) => (
                <li key={s.exercise.id}>
                  <button
                    onClick={() => pick(s.exercise)}
                    className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-3 text-left hover:bg-slate-800"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium text-slate-100">{s.exercise.name}</span>
                      <span className="block text-xs text-slate-400">
                        {[s.exercise.primary_muscles?.join(', '), s.exercise.equipment]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                    <VerdictBadge verdict={s.verdict} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Sheet>
  )
}

function VerdictBadge({ verdict }: { verdict: ExerciseSuggestion['verdict'] }) {
  const equivalent = verdict === 'equivalent'
  return (
    <span
      className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${
        equivalent
          ? 'border-emerald-700/60 bg-emerald-900/30 text-emerald-200'
          : 'border-sky-700/60 bg-sky-900/30 text-sky-200'
      }`}
    >
      {equivalent ? 'Equivalent' : 'Comparable'}
    </span>
  )
}
