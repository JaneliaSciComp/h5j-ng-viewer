// Which datasets are in use, across every tab of this origin.
//
// Storage is shared by every tab on the origin, but each tab only knows what it is
// doing itself. Before startup trimming existed that was nearly enough -- the only
// deleting happened in the tab about to convert, and it protected its own mounted
// volume. Now every tab trims on startup, so one opening could delete the volume another
// is displaying (its view goes black with no error) or a conversion another is halfway
// through (debris, by every rule the trimmer has).
//
// The Web Locks API is the browser's own record of this: a lock lives as long as the
// tab holding it, and any tab can ask which are held. Each tab holds a shared lock on
// what it is using; trimming skips anything locked. Where the API is missing, nothing is
// protected beyond the calling tab's own `keep` list, which is how it was before.

const PREFIX = "h5j-ng-viewer.dataset:"

/** An exclusive lock held for the whole of one dataset's conversion. */
const CONVERT_PREFIX = "h5j-ng-viewer.convert:"

/**
 * How many times this tab holds each dataset's "in use" lock. The browser's lock list
 * says who holds a lock only by client id, which a page cannot know for itself, so this
 * tab counts its own holds to tell them apart from other tabs'.
 */
const ownHolds = new Map<string, number>()

function locks(): LockManager | null {
  return typeof navigator !== "undefined" && navigator.locks
    ? navigator.locks
    : null
}

/**
 * Mark a dataset as in use until the returned function is called, or the tab closes.
 * Shared, so any number of tabs can hold it at once -- this records use, it does not
 * grant exclusive access.
 */
export function holdDataset(datasetId: string): () => void {
  const manager = locks()
  if (!manager) return () => undefined
  let resolve: () => void = () => undefined
  const released = new Promise<void>((done) => {
    resolve = done
  })
  ownHolds.set(datasetId, (ownHolds.get(datasetId) ?? 0) + 1)
  manager
    .request(PREFIX + datasetId, { mode: "shared" }, () => released)
    .catch(() => undefined)
  let releasedOnce = false
  return () => {
    if (releasedOnce) return
    releasedOnce = true
    const count = (ownHolds.get(datasetId) ?? 1) - 1
    if (count > 0) ownHolds.set(datasetId, count)
    else ownHolds.delete(datasetId)
    resolve()
  }
}

/** Every dataset some tab of this origin holds, including this one. Never throws. */
export async function datasetsInUse(): Promise<string[]> {
  const manager = locks()
  if (!manager) return []
  try {
    const { held = [] } = await manager.query()
    return held
      .map((lock) => lock.name ?? "")
      .filter((name) => name.startsWith(PREFIX))
      .map((name) => name.slice(PREFIX.length))
  } catch {
    return []
  }
}

/**
 * Every dataset some OTHER tab of this origin holds. For deciding what this tab may
 * delete: its own volume on screen is its own to remove, another tab's is not.
 * Never throws.
 */
export async function datasetsInUseElsewhere(): Promise<string[]> {
  const manager = locks()
  if (!manager) return []
  try {
    const { held = [] } = await manager.query()
    const counts = new Map<string, number>()
    for (const lock of held) {
      const name = lock.name ?? ""
      if (!name.startsWith(PREFIX)) continue
      const id = name.slice(PREFIX.length)
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    return [...counts]
      .filter(([id, count]) => count > (ownHolds.get(id) ?? 0))
      .map(([id]) => id)
  } catch {
    return []
  }
}

/**
 * Run `convert` holding the exclusive conversion lock for this dataset, so no two tabs
 * convert the same file at once.
 *
 * Two tabs opening the same new link would otherwise both convert it into the same
 * directory: the second fails to open files the first is writing, and its cleanup can
 * delete what the first has written. Instead, the second waits. `onWait` is called if it
 * has to, and `convert` is then told it waited -- by which time the other tab has usually
 * finished, so the caller should look for the finished volume before converting again.
 *
 * Where the Web Locks API is missing, `convert` simply runs.
 */
export async function withConversionLock<T>(
  datasetId: string,
  onWait: () => void,
  convert: (waited: boolean) => Promise<T>
): Promise<T> {
  const manager = locks()
  if (!manager) return convert(false)
  const name = CONVERT_PREFIX + datasetId

  let outcome: { value: T } | null = null
  await manager.request(name, { ifAvailable: true }, async (lock) => {
    if (lock) outcome = { value: await convert(false) }
  })
  if (outcome !== null) return (outcome as { value: T }).value

  onWait()
  return manager.request(name, () => convert(true))
}
