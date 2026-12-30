import { useState } from 'react'
import { useCountdown, fmtClock } from '../../lib/timer'
import type { TimerKind } from './ActiveWorkout'
import { selectOnFocus } from './SetRow'

// Inline countdown shown directly under the set it belongs to. The seconds field
// re-bases the running timer on the fly; ±30s nudges it.
export default function InlineTimerBar({
  timer,
  kind,
  onAdd,
  onSub,
  onSkip,
  onFinish,
}: {
  timer: ReturnType<typeof useCountdown>
  kind: TimerKind
  onAdd: () => void
  onSub: () => void
  onSkip: () => void
  // Hold only: finish the hold now — logs the set done and rolls into rest
  // (vs. onSkip, which just cancels). Rest uses onSkip ("Skip") to dismiss.
  onFinish: () => void
}) {
  const pct = timer.total > 0 ? (timer.remaining / timer.total) * 100 : 0
  const hold = kind === 'hold'
  const accent = hold ? 'text-sky-300' : 'text-amber-300'
  const bar = hold ? 'bg-sky-500' : 'bg-amber-500'
  const border = hold ? 'border-sky-700/50 bg-sky-900/20' : 'border-amber-700/50 bg-amber-900/20'
  // Seeded once when the bar mounts (i.e. when the timer starts); editing it
  // commits a new total via setDuration.
  const [secs, setSecs] = useState(String(timer.total))
  const commit = () => {
    const n = secs === '' ? 0 : Number(secs)
    if (n > 0) timer.setDuration(n)
  }
  return (
    <div className={`mt-2 rounded-lg border px-3 py-2 ${border}`}>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase text-slate-400">
          {hold ? 'Hold' : 'Rest'}
        </span>
        <span className={`font-mono text-lg font-bold ${accent}`}>{fmtClock(timer.remaining)}</span>
        <div className="flex items-center gap-1">
          <input
            type="number"
            inputMode="numeric"
            aria-label="Set timer seconds"
            value={secs}
            onFocus={selectOnFocus}
            onChange={(e) => setSecs(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            className="w-12 rounded bg-slate-800 px-1 py-0.5 text-center text-xs outline-none focus:ring-1 focus:ring-amber-500"
          />
          <span className="text-xs text-slate-500">s</span>
          <button className="rounded px-2 py-0.5 text-xs text-slate-300" onClick={onSub}>
            −30s
          </button>
          <button className="rounded px-2 py-0.5 text-xs text-slate-300" onClick={onAdd}>
            +30s
          </button>
          <button
            className="rounded px-2 py-0.5 text-xs text-slate-300"
            onClick={hold ? onFinish : onSkip}
          >
            {hold ? 'Done' : 'Skip'}
          </button>
        </div>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-700">
        <div className={`h-full ${bar} transition-[width] duration-300`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
