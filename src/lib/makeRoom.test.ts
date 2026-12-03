// makeRoom against faked storage. In its own file because the module mocks apply to
// everything the file imports.

import { beforeEach, describe, expect, it, vi } from "vitest"
import type { DatasetRecord } from "@/lib/evict"

const GB = 1024 ** 3

// What the fakes report, set per test.
const storage = { before: 0, after: 0, quota: 200 * GB }
let records: DatasetRecord[] = []
const removed: string[] = []

vi.mock("@/lib/opfs", async (importOriginal) => {
  let calls = 0
  return {
    ...(await importOriginal<object>()),
    storageEstimate: async () => ({
      usage: calls++ === 0 ? storage.before : storage.after,
      quota: storage.quota,
    }),
    _reset: () => {
      calls = 0
    },
  }
})

vi.mock("@/lib/datasets", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listDatasetRecords: async () => records,
  evictDatasets: async (ids: string[]) => {
    removed.push(...ids)
    return ids.length
  },
}))

vi.mock("@/lib/locks", () => ({
  datasetsInUse: async () => [],
  holdDataset: () => () => undefined,
}))

const opfs = (await import("@/lib/opfs")) as unknown as { _reset: () => void }
const { makeRoom } = await import("@/lib/ingest")

const room = (needed: number) =>
  makeRoom({ needed, keep: [], storageLimitGb: 20, dispatch: () => undefined })

describe("makeRoom", () => {
  beforeEach(() => {
    opfs._reset()
    removed.length = 0
    records = [
      { id: "old", bytes: 3 * GB, lastUsedAt: 1, complete: true },
      { id: "recent", bytes: 16 * GB, lastUsedAt: 2, complete: true },
    ]
  })

  it("does nothing when the file fits within the limit", async () => {
    storage.before = 10 * GB
    expect(await room(4 * GB)).toBeNull()
    expect(removed).toEqual([])
  })

  it("evicts the least recently used volume to stay within the limit", async () => {
    // The review's scenario: a 20 GB cap on a 200 GB quota, 19 GB stored, 4 GB needed.
    storage.before = 19 * GB
    storage.after = 16 * GB
    expect(await room(4 * GB)).toBeNull()
    expect(removed).toEqual(["old"])
  })

  it("refuses when the eviction did not free enough of the limit", async () => {
    // The regression: after evicting, free space was measured against the whole quota
    // (181 GB free here), so this passed and the conversion overshot the 20 GB cap.
    storage.before = 19 * GB
    storage.after = 19 * GB // the removal silently freed nothing
    const message = await room(4 * GB)
    expect(message).toMatch(/only .* is free after clearing older volumes/)
  })
})
