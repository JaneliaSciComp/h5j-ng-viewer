// clearDatasets against a faked OPFS. In its own file because the module mock applies to
// everything the file imports.

import { beforeEach, describe, expect, it, vi } from "vitest"

let stored: string[] = []
const failing = new Set<string>()

vi.mock("@/lib/opfs", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listDatasets: async () => [...stored],
  removeDataset: async (id: string) => {
    if (failing.has(id)) throw new Error(`${id} is locked`)
    stored = stored.filter((other) => other !== id)
  },
}))

const { clearDatasets, describeClear } = await import("@/lib/datasets")

describe("clearDatasets", () => {
  beforeEach(() => {
    stored = ["a", "b", "theirs"]
    failing.clear()
  })

  it("deletes everything not in use elsewhere, and keeps what is", async () => {
    // The regression: the whole tree went in one call, including a volume another tab
    // was showing, whose view then went black.
    const result = await clearDatasets(["theirs"])
    expect(result).toEqual({ removed: 2, kept: 1, failures: [] })
    expect(stored).toEqual(["theirs"])
  })

  it("carries on past one that will not delete, and reports it", async () => {
    failing.add("a")
    const result = await clearDatasets([])
    expect(result.removed).toBe(2)
    expect(result.failures).toEqual(["a is locked"])
    expect(stored).toEqual(["a"])
  })
})

describe("describeClear", () => {
  it("says what was deleted", () => {
    expect(describeClear({ removed: 3, kept: 0, failures: [] })).toBe(
      "Deleted 3 volumes."
    )
  })

  it("says what was kept for another tab, and why", () => {
    expect(describeClear({ removed: 1, kept: 1, failures: [] })).toBe(
      "Deleted 1 volume. Kept 1 volume that is open in another tab."
    )
  })

  it("names the first failure", () => {
    expect(describeClear({ removed: 0, kept: 0, failures: ["a is locked"] })).toBe(
      "Deleted 0 volumes. Could not delete 1 volume: a is locked"
    )
  })

  it("says when there was nothing to delete", () => {
    expect(describeClear({ removed: 0, kept: 0, failures: [] })).toBe(
      "There was nothing to delete."
    )
  })
})
