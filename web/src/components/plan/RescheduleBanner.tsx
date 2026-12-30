import type { PlannedWorkout } from '../../lib/api'

// A day is shown "moved from ..." → "..." in local weekday/month/day form —
// dates arrive as plain YYYY-MM-DD, so parse at local midnight rather than
// letting `new Date(iso)` interpret it as UTC (which can shift the day back
// by a timezone offset).
function fmtLocalDate(iso: string): string {
  return new Date(iso + 'T00:00:00').toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })
}

export function RescheduleBanner({
  moved,
  onDismiss,
}: {
  moved: PlannedWorkout[]
  onDismiss: () => void
}) {
  return (
    <div className="mb-4 rounded-xl border border-amber-700/40 bg-amber-900/15 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-sm text-amber-200">
          <p className="font-semibold">
            🧠 The coach moved {moved.length === 1 ? 'a missed workout' : `${moved.length} missed workouts`}
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-amber-300/80">
            {moved.map((pw) => (
              <li key={pw.id} className="truncate">
                {pw.name} — {pw.rescheduled_from ? fmtLocalDate(pw.rescheduled_from) : '?'} →{' '}
                {fmtLocalDate(pw.scheduled_date)}
              </li>
            ))}
          </ul>
        </div>
        <button
          className="shrink-0 text-amber-400/70 hover:text-amber-200"
          onClick={onDismiss}
          aria-label="Dismiss"
        >
          ✕
        </button>
      </div>
    </div>
  )
}
