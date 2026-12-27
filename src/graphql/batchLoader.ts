/**
 * Collects the ids asked for in one tick and loads their rows with a single call, so a field
 * resolved for a list of parents doesn't query once per parent. Ids without rows get an empty list.
 */
export function createBatchLoader<Row>(
  loadRows: (ids: string[]) => Promise<Row[]>,
  idOf: (row: Row) => string,
): (id: string) => Promise<Row[]> {
  type Batch = Map<string, PromiseWithResolvers<Row[]>>
  let pending: Batch | null = null

  async function load(batch: Batch): Promise<void> {
    pending = null
    try {
      const rows = Map.groupBy(await loadRows([...batch.keys()]), idOf)
      for (const [id, request] of batch) request.resolve(rows.get(id) ?? [])
    } catch (error) {
      for (const request of batch.values()) request.reject(error)
    }
  }

  return (id) => {
    if (!pending) {
      const batch: Batch = new Map()
      pending = batch
      setImmediate(() => void load(batch))
    }
    let request = pending.get(id)
    if (!request) {
      request = Promise.withResolvers<Row[]>()
      pending.set(id, request)
    }
    return request.promise
  }
}
