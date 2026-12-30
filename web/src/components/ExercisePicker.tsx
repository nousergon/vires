import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { exercisesKey, search, useExercises } from '../lib/exerciseSearch'
import { api, type CreateResult, type Exercise, type ExerciseBrief } from '../lib/api'
import { reportWriteFailure } from '../lib/writeFailure'
import { Button, Sheet, Spinner } from './ui'

export default function ExercisePicker({
  open,
  onClose,
  onSelect,
}: {
  open: boolean
  onClose: () => void
  onSelect: (ex: ExerciseBrief) => void
}) {
  const [q, setQ] = useState('')
  const text = q.trim()
  const [suggestion, setSuggestion] = useState<CreateResult | null>(null)
  // Non-blocking "similar exercise" hint: the exercise below is ALREADY
  // created — this only asks which one the user wants to use right now.
  const [hint, setHint] = useState<{ created: Exercise; similarTo: Exercise } | null>(null)
  const [creating, setCreating] = useState(false)
  const qc = useQueryClient()

  // reset transient state whenever the sheet re-opens
  useEffect(() => {
    if (open) {
      setQ('')
      setSuggestion(null)
      setHint(null)
    }
  }, [open])

  // Just the closest few: a short list makes "nothing matches → add new" obvious.
  const { data, isPending, isError } = useExercises(open)
  const hits = data ? search(data, text).slice(0, 6) : []

  function pick(ex: ExerciseBrief) {
    onSelect(ex)
    onClose()
  }

  async function create(force: boolean) {
    setCreating(true)
    try {
      const res = await api.createExercise({ name: text, force }).catch(() => {
        reportWriteFailure('add exercise', new Error('ExercisePicker.create'))
        return null
      })
      if (!res) return
      if (res.created && res.exercise) {
        qc.invalidateQueries({ queryKey: exercisesKey })
        if (res.similar_to) {
          // Advisory only — the new exercise already exists; just ask which
          // one the user wants to use right now. Never blocks the create.
          setHint({ created: res.exercise, similarTo: res.similar_to })
        } else {
          pick(res.exercise)
        }
      } else {
        setSuggestion(res) // exact -> ask the user (real duplicate, hard block)
      }
    } finally {
      setCreating(false)
    }
  }

  const exact = (ex: Exercise) => ({
    id: ex.id,
    name: ex.name,
    primary_muscles: ex.primary_muscles,
    equipment: ex.equipment,
    is_timed: ex.is_timed,
    movement_pattern: ex.movement_pattern,
  })

  return (
    <Sheet open={open} onClose={onClose} title="Add exercise">
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search e.g. RDL or bench press…"
        // See ReplaceExerciseSheet's copy of this: without a declared type and
        // these hints iOS Safari shows its AutoFill accessory bar (passwords /
        // credit cards / contacts) over the results.
        type="search"
        name="exercise-search"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        className="w-full rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-base outline-none focus:border-amber-500"
      />

      {suggestion && suggestion.duplicate_of && (
        <div className="mt-3 rounded-xl border border-amber-700/50 bg-amber-900/20 p-3 text-sm">
          <p className="text-amber-200">
            Already in your library:{' '}
            <span className="font-semibold">{suggestion.duplicate_of.name}</span>
          </p>
          <div className="mt-2 flex gap-2">
            <Button onClick={() => pick(exact(suggestion.duplicate_of!))}>Use it</Button>
            <Button variant="secondary" disabled={creating} onClick={() => create(true)}>
              Create “{text}” anyway
            </Button>
          </div>
        </div>
      )}

      {hint && (
        <div className="mt-3 rounded-xl border border-sky-700/50 bg-sky-900/20 p-3 text-sm">
          <p className="text-sky-200">
            Added “{hint.created.name}”. Similar existing exercise:{' '}
            <span className="font-semibold">{hint.similarTo.name}</span>
          </p>
          <div className="mt-2 flex gap-2">
            <Button onClick={() => pick(exact(hint.created))}>Use new one</Button>
            <Button variant="secondary" onClick={() => pick(exact(hint.similarTo))}>
              Use “{hint.similarTo.name}” instead
            </Button>
          </div>
        </div>
      )}

      {isPending && <Spinner />}
      {isError && !data && <p>Could not load exercises</p>}
      {text && data && hits.length === 0 && <p>No matches</p>}

      <ul className="mt-3 space-y-1">
        {hits.map((ex) => (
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

      {text && data && !suggestion && !hint && (
        <button
          disabled={creating}
          onClick={() => create(false)}
          className="mt-3 w-full rounded-xl border border-dashed border-slate-600 px-3 py-3 text-left text-slate-300 hover:bg-slate-800"
        >
          ➕ Add <span className="font-semibold">“{text}”</span> as a new exercise
        </button>
      )}
    </Sheet>
  )
}
