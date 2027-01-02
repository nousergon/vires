import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Settings, type Weekday, type WeightUnit } from '../lib/api'
import { authClient } from '../lib/authClient'
import { emptyPhone } from '../lib/emptyPhone'
import { listPending } from '../lib/setQueue'
import { useSettings } from '../lib/useSettings'
import { useAuth } from '../lib/useAuth'
import { Button, Card, PageTitle } from '../components/ui'

export default function SettingsPage() {
  const current = useSettings()
  const qc = useQueryClient()
  const [draft, setDraft] = useState<Settings>(current)
  const [saved, setSaved] = useState(false)

  // Sync local draft once settings load.
  useEffect(() => setDraft(current), [current])

  const save = useMutation({
    mutationFn: () => api.updateSettings(draft),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s)
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    },
  })

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) =>
    setDraft((d) => ({ ...d, [k]: v }))

  return (
    <div>
      <PageTitle>Settings</PageTitle>

      <Card className="space-y-5">
        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-300">Weight unit</label>
          <div className="flex gap-2">
            {(['lb', 'kg'] as WeightUnit[]).map((u) => (
              <button
                key={u}
                onClick={() => set('weight_unit', u)}
                className={`flex-1 rounded-xl py-2.5 text-sm font-semibold ${
                  draft.weight_unit === u
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-800 text-slate-300'
                }`}
              >
                {u.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <NumberField
          label="Default rest timer (seconds)"
          value={draft.default_rest_seconds}
          onChange={(v) => set('default_rest_seconds', v)}
        />
        <div className="grid grid-cols-2 gap-3">
          <NumberField
            label="Default sets"
            value={draft.default_sets}
            onChange={(v) => set('default_sets', v)}
          />
          <NumberField
            label="Default reps"
            value={draft.default_reps}
            onChange={(v) => set('default_reps', v)}
          />
        </div>
      </Card>

      <Card className="mt-4 space-y-2">
        <h2 className="text-sm font-semibold text-slate-200">Training schedule</h2>
        <p className="text-xs text-slate-400">
          The coach defaults to these days when you don't name specific ones in a
          request — set once here instead of repeating it every conversation.
        </p>
        <WeekdayPicker
          selected={draft.preferred_weekdays}
          onChange={(v) => set('preferred_weekdays', v)}
        />
      </Card>

      <Card className="mt-4 space-y-1">
        <h2 className="mb-1 text-sm font-semibold text-slate-200">Timer alerts</h2>
        <p className="mb-2 text-xs text-slate-400">
          When a rest or hold timer ends. Keep-awake stops the screen sleeping mid-rest
          so the alert actually reaches you.
        </p>
        <Toggle
          label="Sound"
          on={draft.timer_sound}
          onChange={(v) => set('timer_sound', v)}
        />
        <Toggle
          label="Vibration"
          hint="Android only — iOS has no web vibration"
          on={draft.timer_vibration}
          onChange={(v) => set('timer_vibration', v)}
        />
        <Toggle
          label="Keep screen awake during timers"
          on={draft.timer_keep_awake}
          onChange={(v) => set('timer_keep_awake', v)}
        />
      </Card>

      <Button className="mt-4 w-full" onClick={() => save.mutate()} disabled={save.isPending}>
        {saved ? 'Saved ✓' : 'Save settings'}
      </Button>

      <Account />

      <p className="mt-6 text-center text-xs text-slate-500">
        Vires · vires acquirit eundo
      </p>
    </div>
  )
}

function Account() {
  const { me } = useAuth()
  const logout = useMutation({
    mutationFn: async () => {
      // Sets that cannot be read now may still be there, so it asks about them too.
      const maybeWaiting = await listPending().then(
        (sets) => sets.length > 0,
        () => true,
      )
      if (
        maybeWaiting &&
        !window.confirm('Sets that were not sent are only on this phone. Signing out removes them.')
      )
        return
      // Else someone goes back to the workout and logs a set that is removed without asking. The new page ends it.
      document.body.inert = true
      try {
        // It throws or gives an error back. The session is still open then, so everything stays.
        const answer = await authClient.signOut()
        if (answer?.error) throw new Error('The sign-in service did not sign out')
      } catch (e) {
        document.body.inert = false
        throw e
      }
      await emptyPhone()
      // Loads the page anew: the token, React Query's data and requests under way go too.
      window.location.replace('/app/login')
    },
    // Else it waits without a word while there is no connection.
    networkMode: 'always',
  })

  if (!me) return null

  return (
    <Card className="mt-4 space-y-2">
      <h2 className="text-sm font-semibold text-slate-200">Account</h2>
      <p className="text-xs text-slate-400">
        Logged in as <span className="text-slate-200">{me.email}</span>
        {me.is_admin && ' · admin'}
      </p>
      <Button
        variant="secondary"
        className="w-full"
        disabled={logout.isPending}
        onClick={() => logout.mutate()}
      >
        Log out
      </Button>
      {logout.isError && (
        <p role="alert" className="text-sm text-red-400">
          You are still signed in. Check the connection and try again.
        </p>
      )}
    </Card>
  )
}

const WEEKDAYS: { day: Weekday; label: string }[] = [
  { day: 'monday', label: 'M' },
  { day: 'tuesday', label: 'Tu' },
  { day: 'wednesday', label: 'W' },
  { day: 'thursday', label: 'Th' },
  { day: 'friday', label: 'F' },
  { day: 'saturday', label: 'Sa' },
  { day: 'sunday', label: 'Su' },
]

function WeekdayPicker({
  selected,
  onChange,
}: {
  selected: Weekday[]
  onChange: (v: Weekday[]) => void
}) {
  const toggle = (day: Weekday) =>
    onChange(selected.includes(day) ? selected.filter((d) => d !== day) : [...selected, day])

  return (
    <div className="flex gap-1.5">
      {WEEKDAYS.map(({ day, label }) => (
        <button
          key={day}
          type="button"
          onClick={() => toggle(day)}
          aria-pressed={selected.includes(day)}
          aria-label={day}
          className={`flex-1 rounded-lg py-2 text-xs font-semibold ${
            selected.includes(day)
              ? 'bg-amber-500 text-slate-950'
              : 'bg-slate-800 text-slate-300'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function Toggle({
  label,
  hint,
  on,
  onChange,
}: {
  label: string
  hint?: string
  on: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!on)}
      className="flex w-full items-center justify-between py-2 text-left"
    >
      <span>
        <span className="block text-sm text-slate-200">{label}</span>
        {hint && <span className="block text-[11px] text-slate-500">{hint}</span>}
      </span>
      <span
        className={`relative h-6 w-11 shrink-0 rounded-full transition ${
          on ? 'bg-amber-500' : 'bg-slate-700'
        }`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
            on ? 'left-[1.375rem]' : 'left-0.5'
          }`}
        />
      </span>
    </button>
  )
}

function NumberField({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (v: number) => void
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-slate-300">{label}</span>
      <input
        type="number"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full rounded-xl border border-slate-700 bg-slate-800 px-4 py-2.5 outline-none focus:border-amber-500"
      />
    </label>
  )
}
