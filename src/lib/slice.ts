// Mapping between a Z position and the slice it shows. Neuroglancer shows the slice a
// position falls in, so slice n occupies positions n up to (but not including) n + 1.

/** The slice shown at Z position `z`, kept within the volume's `depth` slices. */
export function sliceAt(z: number, depth: number): number {
  const last = Math.max(0, depth - 1)
  return Math.min(Math.max(Math.floor(z), 0), last)
}

/**
 * The position of slice `n`'s middle. Used when moving to a slice: a position exactly on
 * the boundary between two slices could show either.
 */
export function sliceCenter(n: number): number {
  return n + 0.5
}
