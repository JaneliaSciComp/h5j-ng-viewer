// The arithmetic of a Z-sweep video: which slice each frame shows, how many frames there
// are, and the frame sizes the encoder will accept. Kept apart from the recorder, which
// drives a live viewer, so it can be tested without one.

/** Frames per second of the recorded video. */
export const VIDEO_FPS = 30

/** The video length offered by default, and the range the length field accepts. */
export const DEFAULT_VIDEO_SECONDS = 10
export const VIDEO_SECONDS_MIN = 2
export const VIDEO_SECONDS_MAX = 120

export function clampVideoSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_VIDEO_SECONDS
  return Math.min(
    VIDEO_SECONDS_MAX,
    Math.max(VIDEO_SECONDS_MIN, Math.round(value))
  )
}

/** How many frames a video of this length has. */
export function frameCount(seconds: number, fps = VIDEO_FPS): number {
  return Math.max(2, Math.round(clampVideoSeconds(seconds) * fps))
}

/**
 * The Z position frame `frame` of `frames` shows, sweeping from the first slice to the
 * last and back.
 *
 * One cosine does the whole trip with easing at both ends: (1 - cos 2πt) / 2 rises from
 * 0 to 1 and back over t in [0, 1), starting and turning with zero speed. The last frame
 * stops just short of t = 1, so a looping player goes straight back to frame 0 without
 * showing the first slice twice.
 *
 * Snapped to a whole slice, and to its middle: a position exactly on the boundary between
 * two slices could show either.
 *
 * Computed from the frame's distance to the nearer end, so the way back is exactly the
 * way out reversed. Using t directly, cos(2πt) and cos(2π(1 - t)) differ in their last
 * bits, and rounding can then put the two on neighboring slices.
 *
 * With `ease` false, the sweep moves at a constant speed and turns abruptly at each end.
 */
export function sweepDepth(
  frame: number,
  frames: number,
  depth: number,
  ease = true
): number {
  const last = Math.max(0, depth - 1)
  const fromEnd = frames > 0 ? Math.min(frame, frames - frame) / frames : 0
  const eased = ease ? (1 - Math.cos(2 * Math.PI * fromEnd)) / 2 : 2 * fromEnd
  const slice = Math.min(last, Math.max(0, Math.round(eased * last)))
  return slice + 0.5
}

/** The next even number at or above `n`. H.264 needs even frame dimensions. */
export function evenUp(n: number): number {
  const whole = Math.max(2, Math.ceil(n))
  return whole % 2 === 0 ? whole : whole + 1
}

/** The next even number at or below `n`, and at least 2. */
export function evenDown(n: number): number {
  const whole = Math.max(2, Math.floor(n))
  return whole % 2 === 0 ? whole : whole - 1
}

/**
 * The frame size for the whole XY slice shown at `scale` voxels per pixel: 1 is the
 * data's native resolution, 2 halves each side, and so on.
 */
export function nativeFrame(
  size: { x: number; y: number },
  scale = 1
): { width: number; height: number } {
  return { width: evenUp(size.x / scale), height: evenUp(size.y / scale) }
}

/** Scales to try, finest first, when the encoder cannot take the native size. */
export const NATIVE_FALLBACK_SCALES = [1, 1.5, 2, 3, 4] as const

/**
 * A file name for the video: the shown name without its extension, and what the video
 * is, so a folder of them sorts by dataset.
 */
export function videoFileName(name: string): string {
  const base = name.replace(/\.h5j$/i, "").replace(/[\\/:*?"<>|]+/g, "-")
  return `${base || "volume"}-z-sweep.mp4`
}

/**
 * How big the recorded frames are: what the XY panel shows on screen right now, or the
 * whole slice at the data's own resolution, one voxel per pixel.
 */
export type VideoResolution = "screen" | "native"

/** Everything the record panel lets the user choose. */
export interface VideoSettings {
  resolution: VideoResolution
  /** Length in seconds. */
  seconds: number
  /** Ease in and out at each end of the sweep. */
  ease: boolean
  /** Neuroglancer's scale bar, bottom left. */
  scaleBar: boolean
  /** A `Z = N` label, bottom right. */
  zLabel: boolean
}

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
  resolution: "native",
  seconds: DEFAULT_VIDEO_SECONDS,
  ease: true,
  scaleBar: true,
  zLabel: true,
}
