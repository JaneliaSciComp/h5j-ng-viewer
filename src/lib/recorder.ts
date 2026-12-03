// Recording a video of the XY view sweeping through Z, one fully drawn frame at a time.
//
// Not a screen recording. A recorder running in real time catches slices whose chunks are
// still loading, so the video shows blocky, half-drawn frames, and its timing stutters
// whenever drawing does. Here each frame waits until Neuroglancer reports everything
// visible is loaded and drawn, and is given an exact timestamp, so the video plays smoothly
// however long any frame took to produce.
//
// Uses Neuroglancer internals (`display`, `isReady`), the same ones its own screenshot
// tool relies on. Checked up front, so a version that moves them fails with a message
// rather than partway through.

import {
  BufferTarget,
  CanvasSource,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
} from "mediabunny"
import type { VideoCodec } from "mediabunny"
import type { NeuroglancerViewerInstance } from "@janelia/react-neuroglancer"
import { fitToPane } from "@/lib/fit"
import { DEFAULT_LAYOUT } from "@/lib/ngstate"
import {
  evenDown,
  frameCount,
  NATIVE_FALLBACK_SCALES,
  nativeFrame,
  sweepDepth,
  VIDEO_FPS,
} from "@/lib/zsweep"
import type { VideoResolution } from "@/lib/zsweep"

export interface RecordOptions {
  resolution: VideoResolution
  seconds: number
  /** The volume's size in voxels at full resolution. */
  size: { x: number; y: number; z: number }
  /** Ease in and out at each end of the sweep, rather than a constant speed. */
  ease: boolean
  /** Show Neuroglancer's scale bar in the video. */
  scaleBar: boolean
  /** Label each frame with its slice, `Z = N`, at the bottom right. */
  zLabel: boolean
  /** Called after each frame, with the fraction done. */
  onProgress: (fraction: number) => void
  /** Checked before each frame; true stops the recording. */
  isCancelled: () => boolean
}

export interface RecordResult {
  blob: Blob
  width: number
  height: number
  /** Frames saved before their data finished loading, because loading stalled. */
  stalledFrames: number
}

/** Thrown when the user cancels, so callers can tell it from a failure. */
export class RecordingCancelled extends Error {
  constructor() {
    super("Recording cancelled")
  }
}

/** How long one frame may wait for its data before it is saved as it stands. */
const FRAME_TIMEOUT_MS = 15_000

/** How many frames to wait for Neuroglancer to lay its panels out again. */
const LAYOUT_MAX_FRAMES = 60

/** Codecs to try, most widely playable first. All three fit in an MP4. */
const CODECS: VideoCodec[] = ["avc", "vp9", "av1"]

interface Signal {
  add(handler: () => void): unknown
  remove?(handler: () => void): unknown
}

interface Internals {
  display: {
    canvas: HTMLCanvasElement
    draw(): void
    scheduleRedraw(): void
    updateFinished: Signal
  }
  isReady(): boolean
  state: {
    restoreState(json: unknown): void
    toJSON(): Record<string, unknown>
  }
}

/** The parts of the viewer the recorder needs, or null if this version lacks them. */
function internals(viewer: NeuroglancerViewerInstance): Internals | null {
  const v = viewer as unknown as Partial<Internals> & {
    display?: Partial<Internals["display"]>
  }
  const d = v.display
  const ok =
    typeof v.isReady === "function" &&
    typeof v.state?.toJSON === "function" &&
    typeof v.state?.restoreState === "function" &&
    d !== undefined &&
    d.canvas instanceof HTMLCanvasElement &&
    typeof d.draw === "function" &&
    typeof d.scheduleRedraw === "function" &&
    typeof d.updateFinished?.add === "function"
  return ok ? (viewer as unknown as Internals) : null
}

export async function recordZSweep(
  viewer: NeuroglancerViewerInstance,
  options: RecordOptions
): Promise<RecordResult> {
  const ng = internals(viewer)
  if (!ng) {
    throw new Error(
      "This version of Neuroglancer does not provide what the recorder needs."
    )
  }
  const container = document.querySelector<HTMLElement>(".viewer-area .ng")
  if (!container) throw new Error("The viewer is not on the page.")

  const { size } = options
  const saved = ng.state.toJSON()
  // Everything the recording changes, to put back however it ends.
  const restore: Record<string, unknown> = {
    layout: saved.layout ?? DEFAULT_LAYOUT,
    showAxisLines: saved.showAxisLines ?? true,
    showScaleBar: saved.showScaleBar ?? true,
  }
  if (saved.position !== undefined) restore.position = saved.position
  if (saved.crossSectionScale !== undefined) {
    restore.crossSectionScale = saved.crossSectionScale
  }
  const savedStyle = {
    width: container.style.width,
    height: container.style.height,
  }
  // Mouse input would move the view under the recording; see index.css.
  document.body.classList.add("recording-video")

  try {
    // Only the XY view, and without the crosshair lines, which would sit over the data in
    // every frame. The scale bar is Neuroglancer's own, drawn into its canvas, so showing
    // or hiding it there is what puts it in the video or not.
    const layoutChanged = saved.layout !== DEFAULT_LAYOUT
    ng.state.restoreState({
      layout: DEFAULT_LAYOUT,
      showAxisLines: false,
      showScaleBar: options.scaleBar,
    })
    await waitFor(() => panelRect() !== null, LAYOUT_MAX_FRAMES)
    const before = panelRect()
    if (!before) throw new Error("Neuroglancer did not show the XY view.")

    const position = Array.isArray(saved.position) ? saved.position : []
    let x = Number(position[0] ?? size.x / 2)
    let y = Number(position[1] ?? size.y / 2)
    let width: number
    let height: number
    let codec: VideoCodec | null = null

    if (options.resolution === "native") {
      // The whole slice at one voxel per pixel, or the finest coarser scale the encoder
      // accepts if the native size is too large for it.
      let scale = 1
      let frame = nativeFrame(size)
      for (const candidate of NATIVE_FALLBACK_SCALES) {
        frame = nativeFrame(size, candidate)
        codec = await getFirstEncodableVideoCodec(CODECS, {
          ...frame,
          quality: QUALITY_HIGH,
          frameRate: VIDEO_FPS,
        })
        if (codec) {
          scale = candidate
          break
        }
      }
      if (!codec) throw noEncoder(frame.width, frame.height)
      ;({ width, height } = frame)

      // Neuroglancer draws at the size of its container, so make the container exactly
      // big enough for an XY panel of the frame's size, whatever the window's size.
      const box = container.getBoundingClientRect()
      container.style.width = `${width + (box.width - before.width)}px`
      container.style.height = `${height + (box.height - before.height)}px`
      await waitFor(() => {
        const panel = panelRect()
        return panel !== null && panel.width >= width && panel.height >= height
      }, LAYOUT_MAX_FRAMES)
      ng.state.restoreState({ crossSectionScale: scale })
      x = size.x / 2
      y = size.y / 2
    } else {
      // What the XY panel shows now. If the view was in four panels, the XY panel has
      // just grown, so fit the slice to it rather than leave it a quarter of the frame.
      width = evenDown(before.width)
      height = evenDown(before.height)
      codec = await getFirstEncodableVideoCodec(CODECS, {
        width,
        height,
        quality: QUALITY_HIGH,
        frameRate: VIDEO_FPS,
      })
      if (!codec) throw noEncoder(width, height)
      if (layoutChanged) {
        const scale = fitToPane(size, before.width, before.height)
        if (scale !== null) ng.state.restoreState({ crossSectionScale: scale })
      }
    }

    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d")
    if (!context) throw new Error("Could not create a canvas for the video.")

    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: "in-memory" }),
      target: new BufferTarget(),
    })
    const source = new CanvasSource(canvas, { codec, quality: QUALITY_HIGH })
    output.addVideoTrack(source, { frameRate: VIDEO_FPS })
    await output.start()

    const frames = frameCount(options.seconds)
    let stalledFrames = 0
    try {
      for (let frame = 0; frame < frames; frame += 1) {
        if (options.isCancelled()) throw new RecordingCancelled()
        const z = sweepDepth(frame, frames, size.z, options.ease)
        ng.state.restoreState({ position: [x, y, z] })
        if (!(await waitUntilDrawn(ng, FRAME_TIMEOUT_MS))) stalledFrames += 1
        // Drawn and copied in one step, with nothing awaited between: WebGL may clear
        // the canvas as soon as control returns to the browser.
        ng.display.draw()
        copyPanel(ng.display.canvas, context, width, height)
        if (options.zLabel) {
          drawZLabel(context, width, height, Math.floor(z), size.z - 1)
        }
        await source.add(frame / VIDEO_FPS, 1 / VIDEO_FPS)
        options.onProgress((frame + 1) / frames)
      }
      await output.finalize()
    } catch (err) {
      await output.cancel().catch(() => undefined)
      throw err
    }

    const buffer = output.target.buffer
    if (!buffer) throw new Error("The encoder produced no file.")
    return {
      blob: new Blob([buffer], { type: "video/mp4" }),
      width,
      height,
      stalledFrames,
    }
  } finally {
    container.style.width = savedStyle.width
    container.style.height = savedStyle.height
    ng.state.restoreState(restore)
    document.body.classList.remove("recording-video")
  }
}

/** The part of the File System Access API the save dialog needs. */
interface SavePickerWindow {
  showSaveFilePicker?: (options: {
    suggestedName?: string
    types?: Array<{ description: string; accept: Record<string, string[]> }>
  }) => Promise<FileSystemFileHandle>
}

/**
 * Ask where to save the video, before recording starts.
 *
 * Before, because the browser only shows its save dialog in direct response to a click,
 * and a recording finishes long after the click that started it. Returns the chosen file,
 * null where the browser has no save dialog (the video is then downloaded instead), or
 * "cancelled" if the user closed the dialog, in which case nothing should be recorded.
 */
export async function pickVideoFile(
  suggestedName: string
): Promise<FileSystemFileHandle | null | "cancelled"> {
  const picker = (window as SavePickerWindow).showSaveFilePicker
  if (typeof picker !== "function") return null
  try {
    return await picker({
      suggestedName,
      types: [{ description: "MP4 video", accept: { "video/mp4": [".mp4"] } }],
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return "cancelled"
    }
    // Refused for some other reason, e.g. no user gesture: fall back to a download
    // rather than lose the recording.
    return null
  }
}

/** Write the finished video to the chosen file, or download it if none was chosen. */
export async function writeVideo(
  blob: Blob,
  target: FileSystemFileHandle | null,
  fileName: string
): Promise<void> {
  if (!target) {
    saveVideo(blob, fileName)
    return
  }
  const writable = await target.createWritable()
  try {
    await writable.write(blob)
  } finally {
    await writable.close()
  }
}

/**
 * Remove the file the save dialog chose, when a recording is cancelled or fails. Chrome
 * creates the file as soon as it is chosen, and an empty .mp4 left behind would look like
 * a broken video. `remove()` is Chrome-only, hence the check.
 */
export async function discardVideoFile(
  target: FileSystemFileHandle | null
): Promise<void> {
  const handle = target as (FileSystemFileHandle & { remove?: () => Promise<void> }) | null
  await handle?.remove?.().catch(() => undefined)
}

/** Offer the video as a download. */
export function saveVideo(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  link.click()
  // Revoked after the click has been handled; revoking at once can cancel the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function noEncoder(width: number, height: number): Error {
  return new Error(
    `No video encoder in this browser can produce a ${width} × ${height} video.`
  )
}

/** Where the XY panel is drawn on the page, or null before it is. */
function panelRect(): DOMRect | null {
  const panel = document.querySelector(
    ".viewer-area .neuroglancer-rendered-data-panel"
  )
  const rect = panel?.getBoundingClientRect()
  return rect && rect.width > 0 && rect.height > 0 ? rect : null
}

/**
 * Copy the middle `width` × `height` of the XY panel out of Neuroglancer's canvas. The
 * middle, because the panel can come out a pixel or two larger than asked for, and the
 * slice is centered in it.
 */
function copyPanel(
  source: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  context.fillStyle = "#000"
  context.fillRect(0, 0, width, height)
  const panel = panelRect()
  if (!panel) return
  const box = source.getBoundingClientRect()
  // Canvas pixels per CSS pixel; 1 today, since Neuroglancer ignores devicePixelRatio.
  const ratioX = box.width > 0 ? source.width / box.width : 1
  const ratioY = box.height > 0 ? source.height / box.height : 1
  const left = (panel.left - box.left) * ratioX
  const top = (panel.top - box.top) * ratioY
  const sx = Math.round(left + (panel.width * ratioX - width) / 2)
  const sy = Math.round(top + (panel.height * ratioY - height) / 2)
  context.drawImage(source, sx, sy, width, height, 0, 0, width, height)
}

/**
 * Neuroglancer's scale bar style, from its defaults: bold 15px sans-serif in white, on a
 * translucent black box with 2px of padding, 10px in from the corner. The Z label copies
 * it so the two read as a pair, the scale bar at the bottom left and the label at the
 * bottom right.
 */
const LABEL_STYLE = {
  font: "bold 15px sans-serif",
  textHeight: 15,
  padding: 2,
  offset: 10,
  box: "rgba(0, 0, 0, 0.3)",
  text: "white",
} as const

/**
 * Draw `Z = N` at the bottom right of the frame, N being the slice shown.
 *
 * Laid out the same on every frame, whatever N is, so nothing moves but the digits. The
 * box is sized for the largest slice number the volume has, so it does not grow or shrink
 * as N gains a digit, and "Z =" starts at the same place on every frame. Each digit sits
 * in its own slot as wide as the widest digit, so a font whose "1" is narrower than its
 * "8" cannot shift the digits sideways either.
 */
function drawZLabel(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  slice: number,
  maxSlice: number
): void {
  const { font, textHeight, padding, offset } = LABEL_STYLE
  const prefix = "Z = "
  const digits = String(slice)
  const maxDigits = String(Math.max(slice, maxSlice)).length

  context.font = font
  context.textAlign = "left"
  context.textBaseline = "alphabetic"
  const prefixWidth = context.measureText(prefix).width
  let slotWidth = 0
  let descent = 0
  for (let d = 0; d <= 9; d += 1) {
    const metrics = context.measureText(String(d))
    slotWidth = Math.max(slotWidth, metrics.width)
    descent = Math.max(descent, metrics.actualBoundingBoxDescent || 0)
  }

  const boxWidth = Math.ceil(prefixWidth + maxDigits * slotWidth) + 2 * padding
  const boxHeight = textHeight + Math.ceil(descent) + 2 * padding
  const left = width - offset - boxWidth
  const top = height - offset - boxHeight
  context.fillStyle = LABEL_STYLE.box
  context.fillRect(left, top, boxWidth, boxHeight)

  context.fillStyle = LABEL_STYLE.text
  const baseline = top + padding + textHeight
  const textLeft = left + padding
  context.fillText(prefix, textLeft, baseline)
  for (let i = 0; i < digits.length; i += 1) {
    const digit = digits[i]
    // Centered in its slot, so narrow and wide digits share the same position.
    const inset = (slotWidth - context.measureText(digit).width) / 2
    context.fillText(digit, textLeft + prefixWidth + i * slotWidth + inset, baseline)
  }
}

/**
 * Resolve once Neuroglancer has every visible chunk loaded and drawn, or false after
 * `timeoutMs` if loading stalls.
 *
 * The same rule as Neuroglancer's own screenshots: ready after a redraw, and still ready
 * once pending work has run, so a layer registering a moment late is not missed.
 */
function waitUntilDrawn(ng: Internals, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const signal = ng.display.updateFinished
    let settled = false
    let wasReady = false

    const finish = (drawn: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (typeof remove === "function") remove()
      else signal.remove?.(check)
      resolve(drawn)
    }
    function check() {
      if (settled) return
      if (!ng.isReady()) {
        wasReady = false
        return
      }
      if (!wasReady) {
        wasReady = true
        setTimeout(check, 0)
        return
      }
      finish(true)
    }

    const remove = signal.add(check) as unknown
    const timer = setTimeout(() => finish(false), timeoutMs)
    ng.display.scheduleRedraw()
  })
}

/** Resolve once `ready()` is true, checking once a frame, or after `maxFrames`. */
function waitFor(ready: () => boolean, maxFrames: number): Promise<void> {
  return new Promise((resolve) => {
    let frames = 0
    const step = () => {
      if (ready() || ++frames >= maxFrames) resolve()
      else requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}
