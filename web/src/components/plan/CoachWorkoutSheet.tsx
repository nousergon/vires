import { useState } from 'react'
import { api, type WorkoutPreview } from '../../lib/api'
import { isoDate } from '../../lib/calendar'
import { ErrBanner, exerciseLine, friendlyError } from '../CoachSheet'
import { Button, Sheet } from '../ui'

export function CoachWorkoutSheet({
  date,
  onClose,
  onChanged,
  onStart,
}: {
  date: string
  onClose: () => void
  onChanged: () => void
  onStart: (plannedId: number) => Promise<void>
}) {
  const [message, setMessage] = useState('')
  const [preview, setPreview] = useState<WorkoutPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function close() {
    if (busy && preview) return
    onClose()
  }

  async function ask() {
    setBusy(true)
    setError(null)
    try {
      setPreview(await api.coachWorkout({ message: message.trim(), date }))
    } catch (e) {
      setError(e instanceof Error && /^\d{3}: /.test(e.message)
        ? friendlyError(e.message)
        : 'Could not get a workout preview. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  async function save(start: boolean) {
    if (!preview || (start && date !== isoDate(new Date()))) return
    setBusy(true)
    setError(null)
    let planned
    try {
      planned = await api.createPlanned({
        scheduled_date: date,
        name: preview.name,
        exercises: preview.exercises,
      })
    } catch {
      // The server may have saved the workout before the response was lost.
      onChanged()
      setPreview(null)
      setError('Could not confirm the save. Check the calendar before trying again.')
      setBusy(false)
      return
    }
    onChanged()
    if (start) {
      try {
        await onStart(planned.id)
      } catch {
        setPreview(null)
        setError('Workout saved. Try starting it again from the calendar.')
        setBusy(false)
        return
      }
    }
    onClose()
  }

  return (
    <Sheet open onClose={close} title="Ask the coach">
      <div className="space-y-3 wrap-anywhere">
        <textarea
          aria-label="Workout request"
          placeholder="40 minutes, no barbell"
          rows={3}
          value={message}
          disabled={busy}
          onChange={(e) => {
            setMessage(e.target.value)
            setPreview(null)
            setError(null)
          }}
          className="w-full rounded-xl bg-slate-800 p-3 text-sm outline-none focus:ring-1 focus:ring-amber-500"
        />
        {error && <ErrBanner error={error} />}
        {!preview ? (
          <Button className="w-full" onClick={ask} disabled={busy || !message.trim()}>
            {busy ? 'Thinking…' : 'Ask the coach'}
          </Button>
        ) : (
          <>
            <div className="rounded-lg border border-slate-800 bg-slate-800/40 px-3 py-2">
              <p className="text-sm font-medium text-slate-100">{preview.name}</p>
              <p className="text-sm text-slate-200">{preview.reason}</p>
              <ul className="mt-1 space-y-0.5 text-xs text-slate-400">
                {preview.exercises.map((e) => (
                  <li key={e.order_index}>
                    {exerciseLine(e, preview.weight_unit)}
                    {e.rest_seconds != null && ` · ${e.rest_seconds}s rest`}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex gap-2">
              <Button className="flex-1" onClick={() => save(false)} disabled={busy}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
              {date === isoDate(new Date()) && (
                <Button variant="secondary" onClick={() => save(true)} disabled={busy}>
                  Start
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}
