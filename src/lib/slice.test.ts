import { describe, expect, it } from "vitest"
import { sliceAt, sliceCenter } from "@/lib/slice"

describe("sliceAt", () => {
  it("is the slice the position falls in, as Neuroglancer shows it", () => {
    // The regression: the slider rounded, so at 87.5 (the middle of slice 87, where the
    // view opens on an odd-depth volume and where a recording leaves it) it said 88.
    expect(sliceAt(87, 174)).toBe(87)
    expect(sliceAt(87.5, 174)).toBe(87)
    expect(sliceAt(87.99, 174)).toBe(87)
  })

  it("stays within the volume", () => {
    expect(sliceAt(-3, 174)).toBe(0)
    expect(sliceAt(500, 174)).toBe(173)
  })
})

describe("sliceCenter", () => {
  it("is the middle of the slice, which sliceAt maps back to the same slice", () => {
    expect(sliceCenter(87)).toBe(87.5)
    expect(sliceAt(sliceCenter(87), 174)).toBe(87)
  })
})
