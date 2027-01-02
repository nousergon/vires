import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type CalendarEntry, type PlannedWorkout } from '../lib/api'
import { withWriteFailure } from '../lib/writeFailure'
import { Button, LoadFailed, PageTitle, Spinner } from '../components/ui'
import CoachSheet from '../components/CoachSheet'
import CoachSummaryView from '../components/CoachSummaryView'
import ObjectiveSheet from '../components/ObjectiveSheet'
import ActivityForm from '../components/ActivityForm'
import { AilmentSheet } from '../components/AilmentsPanel'
import SessionDetailSheet from '../components/SessionDetailSheet'
import { AgendaSection, StatusView } from '../components/plan/AgendaSection'
import { CalendarGrid, Dot } from '../components/plan/CalendarGrid'
import { DaySheet } from '../components/plan/DaySheet'
import { ProgramsSection } from '../components/plan/GoalsAndPrograms'
import { RescheduleBanner } from '../components/plan/RescheduleBanner'
import { ACTIVE_KEY } from './WorkoutPage'
import { addMonths, isoDate, MONTH_LABELS, monthMatrix } from '../lib/calendar'

export default function PlanPage() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const today = new Date()
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1))
  const [selected, setSelected] = useState<Date | null>(null)
  const [coachOpen, setCoachOpen] = useState(false)
  const [coachAutoStart, setCoachAutoStart] = useState(false)
  // { open } with an optional id — id present = edit that objective, absent = add
  // new (optionally seeded with the tapped day via `date`, dated objectives only,
  // or forced to a `kind` — e.g. the Status tab's "general objectives" list,
  // which always seeds `open_ended` since it has no date to anchor to).
  const [objectiveSheet, setObjectiveSheet] = useState<{
    open: boolean
    id?: number
    date?: string
    kind?: 'dated' | 'open_ended'
  }>({
    open: false,
  })
  // Add/edit-activity sheet — id present = edit that session (via PATCH),
  // absent = add new (optionally seeded with the tapped day via `date`). One
  // sheet covers both a logged activity and a future/recurring/objective-
  // anchored one (formerly a separate athletic-calendar event) — whether
  // it's planned or happened is derived from date, not a separate flow.
  const [activitySheet, setActivitySheet] = useState<{ open: boolean; id?: number; date?: string }>({
    open: false,
  })
  // New-ailment sheet — always a create flow (ailments are edited/checked-in
  // inline via AilmentsPanel, never re-opened here); `date` seeds onset_date
  // when opened from a calendar day tap.
  const [ailmentSheet, setAilmentSheet] = useState<{ open: boolean; date?: string }>({ open: false })
  const [modifyProgram, setModifyProgram] = useState<{ id: number; name: string } | null>(null)
  const [movedBanner, setMovedBanner] = useState<PlannedWorkout[]>([])
  // A completed routine tapped in the DaySheet — opens the shared logged-
  // session detail (view + tag: tags / pre-workout fuel / energy / intensity).
  const [sessionDetailId, setSessionDetailId] = useState<number | null>(null)
  const [planView, setPlanView] = useState<'calendar' | 'coach' | 'status'>('calendar')

  const openObjective = (id?: number, date?: string, kind?: 'dated' | 'open_ended') =>
    setObjectiveSheet({ open: true, id, date, kind })
  const openActivity = (id?: number, date?: string) => setActivitySheet({ open: true, id, date })
  const openAilment = (date?: string) => setAilmentSheet({ open: true, date })

  // Tapping a virtual (never-materialized) recurring occurrence turns it
  // into a real, linked row first, then opens it for editing — a real id
  // and a merely-projected one both end up going through the same sheet.
  async function openActivityEntry(e: CalendarEntry) {
    if (e.virtual) {
      await withWriteFailure('open that activity', async () => {
        const ws = await api.materializeOccurrence(e.id, e.date)
        qc.invalidateQueries({ queryKey: ['calendar'] })
        openActivity(ws.id, e.date)
      })
    } else {
      openActivity(e.id, e.date)
    }
  }

  const openCoach = (auto: boolean) => {
    setCoachAutoStart(auto)
    setCoachOpen(true)
  }

  // Mechanically slides any missed workout onto the next fit-to-train-on day
  // — no LLM, no confirmation. Fired once per mount; idempotent server-side,
  // so a StrictMode dev double-invoke is a harmless extra no-op call.
  const rescheduleMissed = useMutation({
    mutationFn: api.rescheduleMissed,
    onSuccess: (moved) => {
      if (moved.length > 0) {
        setMovedBanner(moved)
        qc.invalidateQueries({ queryKey: ['calendar'] })
      }
    },
  })
  const checkedReschedule = useRef(false)
  useEffect(() => {
    if (checkedReschedule.current) return
    checkedReschedule.current = true
    rescheduleMissed.mutate()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const weeks = useMemo(() => monthMatrix(month.getFullYear(), month.getMonth()), [month])
  const rangeStart = isoDate(weeks[0][0])
  const rangeEnd = isoDate(weeks[weeks.length - 1][6])

  const { data: entries, isLoading, refetch } = useQuery({
    queryKey: ['calendar', rangeStart, rangeEnd],
    networkMode: 'offlineFirst',
    queryFn: () => api.calendar(rangeStart, rangeEnd),
  })

  const byDate = useMemo(() => {
    const m = new Map<string, CalendarEntry[]>()
    entries?.forEach((e) => m.set(e.date, [...(m.get(e.date) ?? []), e]))
    return m
  }, [entries])

  const { data: programs = [] } = useQuery({ queryKey: ['programs'], queryFn: api.listPrograms })

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['calendar'] })
    qc.invalidateQueries({ queryKey: ['programs'] })
    qc.invalidateQueries({ queryKey: ['active-objective'] })
    qc.invalidateQueries({ queryKey: ['ailments'] })
    qc.invalidateQueries({ queryKey: ['ailments-pending'] })
  }

  function onStarted(sessionId: number) {
    localStorage.setItem(ACTIVE_KEY, String(sessionId))
    nav('/train')
  }

  return (
    <div>
      <PageTitle right={<Button onClick={() => openCoach(false)}>✨ Coach</Button>}>Plan</PageTitle>

      {movedBanner.length > 0 && (
        <RescheduleBanner moved={movedBanner} onDismiss={() => setMovedBanner([])} />
      )}

      <div className="mb-4 flex rounded-xl border border-slate-800 bg-slate-900/60 p-1">
        {(['calendar', 'coach', 'status'] as const).map((v) => (
          <button
            key={v}
            onClick={() => setPlanView(v)}
            className={`flex-1 rounded-lg py-2 text-sm font-medium capitalize ${
              planView === v
                ? 'bg-slate-800 text-amber-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {v === 'calendar' ? 'Calendar' : v === 'coach' ? 'Coach' : 'Status'}
          </button>
        ))}
      </div>

      {planView === 'calendar' ? (
        <>
          <div className="mb-3 flex items-center justify-between">
            <button className="px-2 py-1 text-slate-400" onClick={() => setMonth(addMonths(month, -1))}>
              ‹
            </button>
            <button
              className="text-base font-semibold text-slate-100"
              onClick={() => setMonth(new Date(today.getFullYear(), today.getMonth(), 1))}
            >
              {MONTH_LABELS[month.getMonth()]} {month.getFullYear()}
            </button>
            <button className="px-2 py-1 text-slate-400" onClick={() => setMonth(addMonths(month, 1))}>
              ›
            </button>
          </div>

          {isLoading ? (
            <Spinner />
          ) : !entries ? (
            <LoadFailed onRetry={refetch} />
          ) : (
            <CalendarGrid
              weeks={weeks}
              month={month}
              today={today}
              byDate={byDate}
              onPick={setSelected}
            />
          )}

          <Legend />

          <AgendaSection
            entries={entries ?? []}
            onEditObjective={openObjective}
            onAddObjective={() => openObjective()}
            onGenerate={() => openCoach(true)}
            onEditActivity={openActivityEntry}
            onAddActivity={() => openActivity()}
          />

          <ProgramsSection onModify={setModifyProgram} onChanged={refresh} compact />
        </>
      ) : planView === 'coach' ? (
        <CoachSummaryView
          programs={programs}
          onGenerateCoach={() => openCoach(true)}
          onModifyProgram={setModifyProgram}
          onChanged={refresh}
        />
      ) : (
        <StatusView onAddAilment={() => openAilment()} onChanged={refresh} onEditObjective={openObjective} />
      )}

      <DaySheet
        date={selected}
        entries={selected ? byDate.get(isoDate(selected)) ?? [] : []}
        onClose={() => setSelected(null)}
        onChanged={refresh}
        onStarted={onStarted}
        onEditActivity={openActivityEntry}
        onOpenSession={setSessionDetailId}
        onAddActivity={() => (selected ? openActivity(undefined, isoDate(selected)) : openActivity())}
        onAddObjective={() => (selected ? openObjective(undefined, isoDate(selected)) : openObjective())}
        onEditObjective={(id) => openObjective(id)}
        onAddAilment={() => (selected ? openAilment(isoDate(selected)) : openAilment())}
      />
      <SessionDetailSheet sessionId={sessionDetailId} onClose={() => setSessionDetailId(null)} />
      <ObjectiveSheet
        open={objectiveSheet.open}
        objectiveId={objectiveSheet.id}
        defaultDate={objectiveSheet.date}
        defaultKind={objectiveSheet.kind}
        onClose={() => setObjectiveSheet({ open: false })}
        onSaved={refresh}
      />
      <ActivityForm
        open={activitySheet.open}
        sessionId={activitySheet.id}
        defaultDate={activitySheet.date}
        onClose={() => setActivitySheet({ open: false })}
        onSaved={refresh}
      />
      <AilmentSheet
        open={ailmentSheet.open}
        defaultDate={ailmentSheet.date}
        onClose={() => setAilmentSheet({ open: false })}
        onSaved={refresh}
      />
      <CoachSheet
        open={coachOpen}
        autoStart={coachAutoStart}
        onClose={() => setCoachOpen(false)}
        onSaved={refresh}
      />
      <CoachSheet
        open={!!modifyProgram}
        program={modifyProgram}
        onClose={() => setModifyProgram(null)}
        onSaved={refresh}
      />
    </div>
  )
}

function Legend() {
  return (
    <div className="mt-3 flex flex-wrap justify-center gap-4 text-[11px] text-slate-500">
      <span className="flex items-center gap-1">
        <Dot className="bg-amber-400" /> planned
      </span>
      <span className="flex items-center gap-1">
        <Dot className="bg-emerald-400" /> completed
      </span>
      <span className="flex items-center gap-1">
        <Dot className="bg-fuchsia-400" /> objective
      </span>
      <span className="flex items-center gap-1">
        <span className="h-2 w-2 rounded-full border border-sky-400 bg-transparent" /> upcoming
        activity
      </span>
      <span className="flex items-center gap-1">
        <span className="h-2 w-2 rounded-full border border-rose-400 bg-transparent" /> ailment
      </span>
    </div>
  )
}
