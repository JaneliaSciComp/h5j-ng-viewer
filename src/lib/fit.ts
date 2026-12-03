// Fitting the XY slice to a panel: shared by the viewer, which fits it on load and after
// layout changes, and the video recorder, which fits it to the frame it records.

/** Leaves the slice clear of the panel borders rather than clipped by them. */
export const PANE_FIT_MARGIN = 0.96

/**
 * The `crossSectionScale` -- voxels per pixel -- at which the whole XY slice of a volume
 * this size fits a pane of this many CSS pixels. Null for a pane with no area.
 */
export function fitToPane(
  size: { x: number; y: number },
  width: number,
  height: number,
  margin = PANE_FIT_MARGIN
): number | null {
  const paneWidth = width * margin
  const paneHeight = height * margin
  if (paneWidth <= 0 || paneHeight <= 0) return null
  const scale = Math.max(size.x / paneWidth, size.y / paneHeight)
  return Number.isFinite(scale) && scale > 0 ? scale : null
}
