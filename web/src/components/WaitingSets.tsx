import { useQuery } from '@tanstack/react-query'
import { listPending, remove, type PendingSet } from '../lib/setQueue'

const LOOK_MS = 5_000

const values = ({ body }: PendingSet) =>
  body.reps == null && body.duration_seconds != null ? `${body.duration_seconds} s` : `${body.weight ?? '–'} × ${body.reps ?? '–'}`

/** Shows which sets are only on this phone, so that none stays there or goes without the user knowing. */
export default function WaitingSets() {
  const { data = [], isError, refetch } = useQuery({
    queryKey: ['waiting-sets'],
    // A set that is just being sent isn't news.
    queryFn: async () => (await listPending()).filter(({ enqueuedAt }) => Date.now() - enqueuedAt > LOOK_MS),
    refetchInterval: LOOK_MS,
    staleTime: 0,
    retry: false,
  })
  const refused = data.filter((set) => set.refused)
  const waiting = data.length - refused.length
  if (!isError && !data.length) return null

  async function dismiss() {
    for (const set of refused) await remove(set.clientUuid)
    await refetch()
  }

  return (
    <div role="status" className="mb-3 space-y-1 rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-200">
      {isError && <p>This phone can't store sets. Without a connection, they aren't saved.</p>}
      {waiting > 0 && <p>Not sent yet: {waiting} {waiting === 1 ? 'set' : 'sets'}. Vires tries again every minute.</p>}
      {refused.length > 0 && (
        <p>
          Not saved, because the workout is gone or a value is wrong: {refused.map(values).join(', ')}.{' '}
          <button className="font-semibold underline" onClick={dismiss}>
            OK, remove
          </button>
        </p>
      )}
    </div>
  )
}
