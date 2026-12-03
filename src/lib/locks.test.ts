// The cross-tab lock helpers, against a fake of the browser's Web Locks API. "Another tab"
// is simulated by taking a lock directly on the fake, outside the helpers this tab uses.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  datasetsInUse,
  datasetsInUseElsewhere,
  holdDataset,
  withConversionLock,
} from "@/lib/locks"

type Mode = "shared" | "exclusive"
interface Options {
  mode?: Mode
  ifAvailable?: boolean
}
type Callback = (lock: { name: string; mode: Mode } | null) => unknown

/** Enough of LockManager for these helpers: shared and exclusive locks, and waiting. */
class FakeLocks {
  private held: Array<{ name: string; mode: Mode }> = []
  private waiting: Array<() => void> = []

  async request(name: string, a: Options | Callback, b?: Callback) {
    const options = typeof a === "function" ? {} : a
    const callback = (typeof a === "function" ? a : b) as Callback
    const mode = options.mode ?? "exclusive"
    const free = () =>
      this.held.every(
        (lock) => lock.name !== name || (mode === "shared" && lock.mode === "shared")
      )
    if (!free()) {
      if (options.ifAvailable) return callback(null)
      await new Promise<void>((resolve) => {
        const check = () => (free() ? resolve() : this.waiting.push(check))
        check()
      })
    }
    const lock = { name, mode }
    this.held.push(lock)
    try {
      return await callback(lock)
    } finally {
      this.held.splice(this.held.indexOf(lock), 1)
      const waiting = this.waiting
      this.waiting = []
      for (const check of waiting) check()
    }
  }

  async query() {
    return { held: this.held.map((lock) => ({ ...lock })), pending: [] }
  }
}

/** Let the fake grant pending requests. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Simulate another tab holding a lock until the returned function is called. */
function otherTab(fake: FakeLocks, name: string, mode: Mode): () => void {
  let release = () => undefined as void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  void fake.request(name, { mode }, () => held)
  return release
}

let fake: FakeLocks

beforeEach(() => {
  fake = new FakeLocks()
  vi.stubGlobal("navigator", { locks: fake })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("datasetsInUseElsewhere", () => {
  it("does not count this tab's own volume", async () => {
    const release = holdDataset("mine")
    await settle()
    expect(await datasetsInUse()).toEqual(["mine"])
    expect(await datasetsInUseElsewhere()).toEqual([])
    release()
  })

  it("counts a volume another tab is using", async () => {
    const release = otherTab(fake, "h5j-ng-viewer.dataset:theirs", "shared")
    await settle()
    expect(await datasetsInUseElsewhere()).toEqual(["theirs"])
    release()
  })

  it("counts a volume both tabs are using", async () => {
    const mine = holdDataset("both")
    const theirs = otherTab(fake, "h5j-ng-viewer.dataset:both", "shared")
    await settle()
    expect(await datasetsInUseElsewhere()).toEqual(["both"])
    mine()
    theirs()
  })

  it("stops counting this tab's hold once released", async () => {
    const release = holdDataset("gone")
    await settle()
    release()
    release() // releasing twice must not upset the count
    await settle()
    expect(await datasetsInUse()).toEqual([])
  })
})

describe("withConversionLock", () => {
  it("converts at once when no other tab is converting the file", async () => {
    const onWait = vi.fn()
    const result = await withConversionLock("free", onWait, async (waited) => waited)
    expect(result).toBe(false)
    expect(onWait).not.toHaveBeenCalled()
  })

  it("waits for another tab's conversion, then says it waited", async () => {
    const release = otherTab(fake, "h5j-ng-viewer.convert:busy", "exclusive")
    await settle()
    const onWait = vi.fn()
    const convert = vi.fn(async (waited: boolean) => waited)
    const pending = withConversionLock("busy", onWait, convert)
    await settle()
    expect(onWait).toHaveBeenCalledTimes(1)
    expect(convert).not.toHaveBeenCalled()

    release()
    expect(await pending).toBe(true)
    expect(convert).toHaveBeenCalledWith(true)
  })

  it("passes a conversion's failure on to its caller", async () => {
    await expect(
      withConversionLock("fails", () => undefined, async () => {
        throw new Error("disk full")
      })
    ).rejects.toThrow("disk full")
  })
})
