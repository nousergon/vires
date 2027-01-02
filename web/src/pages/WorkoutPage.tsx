import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { api, type PendingAilmentCheckIn } from '../lib/api'
import { isoDate } from '../lib/calendar'
import { reportWriteFailure, withWriteFailure } from '../lib/writeFailure'
import { Button, Card, EmptyState, LoadFailed, PageTitle, Sheet, Spinner } from '../components/ui'
import ActivityForm from '../components/ActivityForm'
import { AilmentCheckInForm } from '../components/AilmentsPanel'
import ActiveWorkout from '../components/workout/ActiveWorkout'

export const ACTIVE_KEY = 'vires.activeWorkout'

function useActiveId(): [number | null, (id: number | null) => void] {
  const [id, setId] = useState<number | null>(() => {
    const raw = localStorage.getItem(ACTIVE_KEY)
    return raw ? Number(raw) : null
  })
  const set = (v: number | null) => {
    if (v == null) localStorage.removeItem(ACTIVE_KEY)
    else localStorage.setItem(ACTIVE_KEY, String(v))
    setId(v)
  }
  return [id, set]
}

export default function WorkoutPage() {
  const [activeId, setActiveId] = useActiveId()
  return activeId == null ? (
    <StartView onStarted={setActiveId} />
  ) : (
    <ActiveWorkout id={activeId} onClear={() => setActiveId(null)} />
  )
}

// --------------------------------------------------------------------------- //
function StartView({ onStarted }: { onStarted: (id: number) => void }) {
  const { data: templates, isLoading, refetch } = useQuery({
    queryKey: ['templates'],
    networkMode: 'offlineFirst',
    queryFn: api.listTemplates,
  })
  const startAction = 'start a workout'
  const start = useMutation({
    mutationFn: (templateId: number | null) => api.startWorkout({ template_id: templateId }),
    onSuccess: (ws) => onStarted(ws.id),
    onError: (e) => reportWriteFailure(startAction, e),
  })
  const [activityOpen, setActivityOpen] = useState(false)
  // Same-day ailment check-in gate — mirrors PlanPage's planned-
  // start gate so ad-hoc/template starts from the default Train tab ask too.
  const [checkInGate, setCheckInGate] = useState<{
    pending: PendingAilmentCheckIn[]
    templateId: number | null
  } | null>(null)

  async function requestStart(templateId: number | null) {
    await withWriteFailure(startAction, async () => {
      const pending = await api.pendingAilmentCheckIns(isoDate(new Date()))
      if (pending.length > 0) {
        setCheckInGate({ pending, templateId })
        return
      }
      start.mutate(templateId)
    })
  }

  return (
    <div>
      <PageTitle>Train</PageTitle>
      <Button className="w-full" onClick={() => requestStart(null)} disabled={start.isPending}>
        Start empty workout
      </Button>
      <Button variant="secondary" className="mt-2 w-full" onClick={() => setActivityOpen(true)}>
        🏃 Log an activity
      </Button>
      <ActivityForm open={activityOpen} onClose={() => setActivityOpen(false)} />

      <h2 className="mb-2 mt-6 text-sm font-semibold uppercase tracking-wide text-slate-400">
        Start from a routine
      </h2>
      {isLoading ? (
        <Spinner />
      ) : !templates ? (
        <LoadFailed onRetry={refetch} />
      ) : templates.length === 0 ? (
        <EmptyState title="No routines yet" hint="Build one in the Routines tab." />
      ) : (
        <div className="space-y-2">
          {templates.map((t) => (
            <Card key={t.id} className="flex items-center justify-between">
              <div>
                <div className="font-semibold text-slate-100">{t.name}</div>
                <div className="text-xs text-slate-400">{t.exercise_count} exercises</div>
              </div>
              <Button
                variant="secondary"
                onClick={() => requestStart(t.id)}
                disabled={start.isPending}
              >
                Start
              </Button>
            </Card>
          ))}
        </div>
      )}

      <Sheet
        open={checkInGate != null}
        onClose={() => setCheckInGate(null)}
        title="Ailment check-in"
      >
        {checkInGate && (
          <AilmentCheckInForm
            pending={checkInGate.pending}
            onCancel={() => setCheckInGate(null)}
            onDone={() => {
              const templateId = checkInGate.templateId
              setCheckInGate(null)
              start.mutate(templateId)
            }}
          />
        )}
      </Sheet>
    </div>
  )
}
