import { useQuery, useQueryClient, type Query } from '@tanstack/react-query'
import { listPending, remove } from '../lib/setQueue'
import { drainQueue } from '../lib/setSync'

export const WAITING_SETS = ['waiting-sets']

/** Sends the sets that are only on this phone: now, when the connection is back, and every minute. Shows how many are left. */
export default function WaitingSets() {
  const client = useQueryClient()
  const { data, isError, refetch } = useQuery({
    queryKey: WAITING_SETS,
    queryFn: async () => {
      const { sent, waiting, owner } = await drainQueue()
      if (sent) {
        // Else the open workout goes on without the set, and someone adds it again.
        const others = { predicate: ({ queryKey }: Query) => queryKey[0] !== WAITING_SETS[0] }
        // A first load that is under way can miss the set, and invalidating doesn't start it again.
        await client.cancelQueries(others)
        void client.invalidateQueries(others)
      }
      return { waiting, owner }
    },
    refetchInterval: 60_000,
    // Without a connection it can still count.
    networkMode: 'always',
    refetchOnReconnect: 'always',
    retry: false,
  })
  if (!isError && !data?.waiting) return null

  async function forget() {
    if (!window.confirm('Remove the sets that were not sent? They are only on this phone.')) return
    for (const { clientUuid, owner } of await listPending())
      // Someone else can be signed in by now. The yes was not for their sets.
      if (owner === data?.owner) await remove(clientUuid)
    await refetch()
  }

  return (
    <p role="status" className="mb-3 rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-200">
      {isError ? (
        "This phone can't store sets. Without a connection, they aren't saved."
      ) : (
        <>
          Sets not sent yet: {data?.waiting}. Vires tries again every minute.{' '}
          <button className="font-semibold underline" onClick={() => void forget()}>
            Remove
          </button>
        </>
      )}
    </p>
  )
}
