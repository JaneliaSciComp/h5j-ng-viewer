// getFFmpeg against a fake ffmpeg whose first load fails. In its own file because the
// module mock applies to everything the file imports, and getFFmpeg memoizes per module.

import { describe, expect, it, vi } from "vitest"

let loads = 0
vi.mock("@ffmpeg/ffmpeg", () => ({
  createFFmpeg: () => ({
    load: async () => {
      loads += 1
      if (loads === 1) throw new Error("core download failed")
    },
  }),
}))

const { getFFmpeg } = await import("@/lib/h5j")

describe("getFFmpeg", () => {
  it("tries again after a failed load instead of repeating the failure", async () => {
    await expect(getFFmpeg()).rejects.toThrow("core download failed")
    await expect(getFFmpeg()).resolves.toBeDefined()
    expect(loads).toBe(2)
  })

  it("keeps the instance once a load has succeeded", async () => {
    const first = await getFFmpeg()
    expect(await getFFmpeg()).toBe(first)
    expect(loads).toBe(2)
  })
})
