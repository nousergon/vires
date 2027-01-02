import { useQuery, useQueryClient, type Query } from '@tanstack/react-query'
import { listPending, removeEntry } from '../lib/setQueue'
import { drainQueue } from '../lib/setSync'

export const WAITING_SETS = ['waiting-sets']
const others = { predicate: ({ queryKey }: Query) => queryKey[0] !== WAITING_SETS[0] }

/** Sends the sets, and the changes of sets, that are only on this phone: now, when the connection is back, and every minute. Shows how many are left. */
export default function WaitingSets() {
  const client = useQueryClient()
  const { data, isError, refetch } = useQuery({
    queryKey: WAITING_SETS,
    queryFn: async () => {
      const { sent, waiting } = await drainQueue()
      if (sent) {
        // Else the open workout goes on without the set, and someone adds it again.
        // A first load that is under way can miss the set, and invalidating doesn't start it again.
        await client.cancelQueries(others)
        void client.invalidateQueries(others)
      }
      return waiting
    },
    refetchInterval: 60_000,
    // Without a connection it can still count.
    networkMode: 'always',
    refetchOnReconnect: 'always',
    retry: false,
  })
  if (!isError && !data) return null

  async function forget() {
    // What comes after the question stays.
    const listed = await listPending()
    if (!window.confirm('Remove the sets and changes that were not sent? They are only on this phone.')) return
    for (const entry of listed) await removeEntry(entry)
    await refetch()
    // The open workout shows the changes until now.
    void client.invalidateQueries(others)
  }

  return (
    <p role="status" className="mb-3 rounded-lg bg-amber-500/15 px-3 py-2 text-xs text-amber-200">
      {isError ? (
        "This phone can't store sets. Without a connection, they aren't saved."
      ) : (
        <>
          Sets and changes not sent yet: {data}. Vires tries again every minute.{' '}
          <button className="font-semibold underline" onClick={() => void forget()}>
            Remove
          </button>
        </>
      )}
    </p>
  )
}
