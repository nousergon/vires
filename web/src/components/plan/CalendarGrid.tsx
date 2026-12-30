import type { CalendarEntry } from '../../lib/api'
import { isoDate, sameDay, WEEKDAY_LABELS } from '../../lib/calendar'

// --------------------------------------------------------------------------- //
export function Dot({ className }: { className: string }) {
  return <span className={`h-1.5 w-1.5 rounded-full ${className}`} />
}

export function CalendarGrid({
  weeks,
  month,
  today,
  byDate,
  onPick,
}: {
  weeks: Date[][]
  month: Date
  today: Date
  byDate: Map<string, CalendarEntry[]>
  onPick: (d: Date) => void
}) {
  return (
    <div className="select-none">
      <div className="mb-1 grid grid-cols-7 text-center text-[10px] uppercase text-slate-500">
        {WEEKDAY_LABELS.map((l) => (
          <div key={l}>{l}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {weeks.flat().map((d, i) => {
          const inMonth = d.getMonth() === month.getMonth()
          const iso = isoDate(d)
          const es = byDate.get(iso) ?? []
          const planned = es.some((e) => e.kind === 'planned' && e.status === 'planned')
          const done = es.some(
            (e) =>
              (e.kind === 'session' && e.status === 'completed') ||
              (e.kind === 'planned' && e.status === 'completed'),
          )
          // A fulfilled planned entry carries its session's live status (the
          // session row itself is absorbed), so the pulse covers both kinds.
          const active = es.some(
            (e) => (e.kind === 'session' || e.kind === 'planned') && e.status === 'in_progress',
          )
          const peak = es.some((e) => e.kind === 'objective')
          const inBlock = es.some((e) => e.kind === 'objective_block')
          // Upcoming activities/events (constraints) render as a distinct
          // point MARKER — a small hollow ring badge — never the filled
          // objective "band" background, so events and objectives stay
          // visually distinct. Same 'session' kind as a logged activity,
          // filtered to status='upcoming' (covers both a materialized future
          // row and a virtual not-yet-materialized occurrence).
          const eventCount = es.filter(
            (e) => e.kind === 'session' && e.session_type === 'activity' && e.status === 'upcoming',
          ).length
          const hasAilment = es.some((e) => e.kind === 'ailment')
          const isToday = sameDay(d, today)
          return (
            <button
              key={i}
              onClick={() => onPick(d)}
              aria-label={iso}
              className={`relative flex aspect-square flex-col items-center justify-center rounded-lg text-sm ${
                inMonth ? 'text-slate-200' : 'text-slate-600'
              } ${isToday ? 'ring-1 ring-amber-500' : ''} ${
                inBlock ? 'bg-fuchsia-500/10' : es.length ? 'bg-slate-800/60' : 'hover:bg-slate-800/40'
              }`}
            >
              {eventCount > 0 && (
                <span
                  className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full border border-sky-400 bg-transparent"
                  aria-label="athletic event"
                  title="athletic event"
                />
              )}
              {hasAilment && (
                <span
                  className="absolute left-0.5 top-0.5 h-2 w-2 rounded-full border border-rose-400 bg-transparent"
                  aria-label="ailment"
                  title="ailment"
                />
              )}
              <span>{d.getDate()}</span>
              <span className="mt-0.5 flex h-1.5 gap-0.5">
                {planned && <Dot className="bg-amber-400" />}
                {done && <Dot className="bg-emerald-400" />}
                {active && <Dot className="bg-amber-400 animate-pulse" />}
                {peak && <Dot className="bg-fuchsia-400" />}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
