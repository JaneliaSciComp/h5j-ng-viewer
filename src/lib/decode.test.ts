// decodeChannel against a fake ffmpeg and a fake H5J loader. In its own file because the
// module mocks apply to everything the file imports.

import { describe, expect, it, vi } from "vitest"

// ffmpeg's in-memory file system, shared by every decode, as in the real app.
const files = new Set<string>()
const events: string[] = []

vi.mock("@ffmpeg/ffmpeg", () => ({
  createFFmpeg: () => ({
    load: async () => undefined,
    FS: (action: string, path: string) => {
      if (action === "readdir") return [".", "..", ...files]
      if (action === "unlink") files.delete(path)
      return undefined
    },
  }),
}))

vi.mock("@janelia/web-h5j-loader", () => ({
  readH5JChannelUint16: async (name: string) => {
    events.push(`start ${name}`)
    files.add(`${name}.h5j`)
    // Long enough that a second decode would interleave if nothing stopped it.
    await new Promise((resolve) => setTimeout(resolve, 5))
    files.add(`${name}.raw`)
    events.push(`end ${name}`)
    if (name === "bad") return null
    return new Uint16Array(4)
  },
  readH5JChannelUint8: async () => new Uint8Array(4),
}))

const { decodeChannel } = await import("@/lib/h5j")
const file = { filename: "f", attrs: {}, get: () => undefined }

describe("decodeChannel", () => {
  it("runs overlapping decodes one after the other", async () => {
    events.length = 0
    await Promise.all([
      decodeChannel(file, "A", 16),
      decodeChannel(file, "B", 16),
    ])
    // The regression: a second decode started while the first was running, and the
    // first one's cleanup deleted the second one's files from the shared file system.
    expect(events).toEqual(["start A", "end A", "start B", "end B"])
  })

  it("leaves nothing behind in ffmpeg's file system", async () => {
    await Promise.all([
      decodeChannel(file, "C", 16),
      decodeChannel(file, "D", 16),
    ])
    expect([...files]).toEqual([])
  })

  it("keeps going after a failed decode, and reports the failure to its caller", async () => {
    events.length = 0
    const failed = decodeChannel(file, "bad", 16)
    const next = decodeChannel(file, "E", 16)
    await expect(failed).rejects.toThrow('failed to decode channel "bad"')
    await expect(next).resolves.toHaveLength(4)
    expect(events).toEqual(["start bad", "end bad", "start E", "end E"])
    expect([...files]).toEqual([])
  })
})
