import { describe, expect, it } from "vitest"
import {
  clampVideoSeconds,
  DEFAULT_VIDEO_SECONDS,
  evenDown,
  evenUp,
  frameCount,
  nativeFrame,
  sweepDepth,
  VIDEO_SECONDS_MAX,
  VIDEO_SECONDS_MIN,
  videoFileName,
} from "@/lib/zsweep"

describe("sweepDepth", () => {
  const depth = 174
  const frames = 300

  it("starts on the first slice and turns on the last", () => {
    expect(sweepDepth(0, frames, depth)).toBe(0.5)
    expect(sweepDepth(frames / 2, frames, depth)).toBe(depth - 1 + 0.5)
  })

  it("comes back the way it went", () => {
    for (let frame = 1; frame < frames / 2; frame += 1) {
      expect(sweepDepth(frames - frame, frames, depth)).toBe(
        sweepDepth(frame, frames, depth)
      )
    }
  })

  it("never moves backward on the way out", () => {
    let previous = -1
    for (let frame = 0; frame <= frames / 2; frame += 1) {
      const z = sweepDepth(frame, frames, depth)
      expect(z).toBeGreaterThanOrEqual(previous)
      previous = z
    }
  })

  it("eases: it moves slowly at the ends and fastest in the middle", () => {
    const step = (frame: number) =>
      sweepDepth(frame + 1, frames, depth) - sweepDepth(frame, frames, depth)
    expect(step(0)).toBeLessThan(step(frames / 4))
    expect(step(frames / 2 - 2)).toBeLessThan(step(frames / 4))
  })

  it("always lands on the middle of a real slice", () => {
    for (let frame = 0; frame < frames; frame += 7) {
      const z = sweepDepth(frame, frames, depth)
      expect(z % 1).toBe(0.5)
      expect(z).toBeGreaterThanOrEqual(0.5)
      expect(z).toBeLessThanOrEqual(depth - 0.5)
    }
  })

  it("moves at a constant speed when easing is off", () => {
    const step = (frame: number) =>
      sweepDepth(frame + 1, frames, depth, false) -
      sweepDepth(frame, frames, depth, false)
    // Rounding to whole slices makes single steps uneven; spans of equal length match.
    const span = (from: number) =>
      sweepDepth(from + 30, frames, depth, false) - sweepDepth(from, frames, depth, false)
    expect(Math.abs(span(0) - span(90))).toBeLessThanOrEqual(1)
    expect(step(0)).toBeGreaterThan(0)
    expect(sweepDepth(frames / 2, frames, depth, false)).toBe(depth - 1 + 0.5)
  })

  it("copes with a volume one slice deep", () => {
    expect(sweepDepth(10, frames, 1)).toBe(0.5)
  })
})

describe("frameCount and clampVideoSeconds", () => {
  it("is the length times 30 frames per second", () => {
    expect(frameCount(10)).toBe(300)
  })

  it("keeps the length inside its range, and rounds it", () => {
    expect(clampVideoSeconds(0)).toBe(VIDEO_SECONDS_MIN)
    expect(clampVideoSeconds(1e6)).toBe(VIDEO_SECONDS_MAX)
    expect(clampVideoSeconds(7.4)).toBe(7)
  })

  it("falls back to the default for a blank or nonsense value", () => {
    expect(clampVideoSeconds(Number.NaN)).toBe(DEFAULT_VIDEO_SECONDS)
  })
})

describe("frame sizes", () => {
  it("rounds to even sizes, as H.264 requires", () => {
    expect(evenUp(1209)).toBe(1210)
    expect(evenUp(1210)).toBe(1210)
    expect(evenDown(799.6)).toBe(798)
    expect(evenDown(1)).toBe(2)
  })

  it("gives the whole slice at the native resolution, or a fraction of it", () => {
    expect(nativeFrame({ x: 1210, y: 565 })).toEqual({ width: 1210, height: 566 })
    expect(nativeFrame({ x: 1210, y: 565 }, 2)).toEqual({
      width: 606,
      height: 284,
    })
  })
})

describe("videoFileName", () => {
  it("names the video after the dataset", () => {
    expect(videoFileName("R80A07-stack.h5j")).toBe("R80A07-stack-z-sweep.mp4")
  })

  it("replaces characters a file name cannot hold", () => {
    expect(videoFileName("brain: sample/3")).toBe("brain- sample-3-z-sweep.mp4")
  })
})
