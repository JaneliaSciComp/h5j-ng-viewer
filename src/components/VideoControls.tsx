import { useEffect, useState } from "react"
import type { ReactElement } from "react"
import { VIDEO_SECONDS_MAX, VIDEO_SECONDS_MIN } from "@/lib/zsweep"
import type { VideoSettings } from "@/lib/zsweep"

const POPOVER_ID = "video-popover"
// Matches `anchor-name` on `.video-record` in index.css.
const ANCHOR = "--video-record"

/**
 * Recording a video of the XY view sweeping through Z and back. A button in the bar opens
 * a small panel with the settings, so they cost no bar width.
 *
 * Record first asks where to save the video, then records it there. While recording, the
 * button shows the progress and the panel offers Cancel.
 */
export function VideoControls(props: {
  /** False until a volume is fully converted and on screen. */
  enabled: boolean
  settings: VideoSettings
  /** The frame size at native resolution, for the label; null before it is known. */
  nativeSize: { width: number; height: number } | null
  status: "idle" | "requested" | "running"
  progress: number | null
  message: string | null
  onSettingsChange: (settings: Partial<VideoSettings>) => void
  onRecord: () => void
  onCancel: () => void
}): ReactElement {
  const { settings } = props
  const change = props.onSettingsChange
  const busy = props.status !== "idle"
  const percent = Math.round((props.progress ?? 0) * 100)

  // Typed freely and committed on Enter or when focus leaves the field, so typing "15"
  // does not get clamped to the minimum after the "1".
  const [draft, setDraft] = useState(String(settings.seconds))
  useEffect(() => setDraft(String(settings.seconds)), [settings.seconds])
  const commit = () => {
    const value = Number(draft)
    if (draft.trim() === "" || !Number.isFinite(value)) {
      setDraft(String(settings.seconds))
    } else {
      change({ seconds: value })
    }
  }

  const buttonTitle = busy
    ? `Recording video, ${percent}% done. Click for details or to cancel.`
    : props.enabled
      ? "Record a video sweeping through the slices"
      : "Record a video — available once the volume has finished converting"

  const native = props.nativeSize
    ? `Native (${props.nativeSize.width} × ${props.nativeSize.height})`
    : "Native"

  return (
    <>
      <button
        type="button"
        className="icon-button video-record"
        data-recording={busy}
        disabled={!props.enabled && !busy}
        popoverTarget={POPOVER_ID}
        title={buttonTitle}
        aria-label={buttonTitle}
      >
        {busy ? (
          <span className="video-record-progress">{percent}%</span>
        ) : (
          // A video camera: body and lens.
          <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
            <rect
              x="1.5"
              y="5"
              width="11.5"
              height="10"
              rx="1.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <path d="M13 9l5.5-3v8L13 11z" fill="currentColor" />
          </svg>
        )}
      </button>

      <div
        id={POPOVER_ID}
        popover="auto"
        className="video-popover"
        style={{ positionAnchor: ANCHOR }}
        aria-label="Record a video"
      >
        <div className="popover-header">
          <span className="popover-title">Record a video</span>
          <button
            type="button"
            className="popover-close"
            popoverTarget={POPOVER_ID}
            popoverTargetAction="hide"
            title="Close (Esc)"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <p className="video-note">
          The XY view sweeps from the first slice to the last and back, easing at
          each end. Each frame waits until its data has loaded, so recording takes
          longer than the video lasts.
        </p>

        <div className="video-row">
          <span className="video-label">Resolution</span>
          <span className="video-choices" role="group" aria-label="Resolution">
            <button
              type="button"
              className="video-choice"
              aria-pressed={settings.resolution === "screen"}
              disabled={busy}
              onClick={() => change({ resolution: "screen" })}
              title="The XY view as it appears on screen, at its current zoom"
            >
              On screen
            </button>
            <button
              type="button"
              className="video-choice"
              aria-pressed={settings.resolution === "native"}
              disabled={busy}
              onClick={() => change({ resolution: "native" })}
              title="The whole slice at the data's own resolution, one voxel per pixel"
            >
              {native}
            </button>
          </span>
        </div>

        <div className="video-row">
          <label className="video-label" htmlFor="video-seconds">
            Length
          </label>
          <span className="video-length">
            <button
              type="button"
              className="video-step"
              disabled={busy || settings.seconds <= VIDEO_SECONDS_MIN}
              onClick={() => change({ seconds: settings.seconds - 1 })}
              title="One second shorter"
              aria-label="One second shorter"
            >
              −
            </button>
            <input
              id="video-seconds"
              className="video-seconds"
              type="number"
              min={VIDEO_SECONDS_MIN}
              max={VIDEO_SECONDS_MAX}
              step={1}
              value={draft}
              disabled={busy}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit()
              }}
              title={`Video length in seconds, ${VIDEO_SECONDS_MIN} to ${VIDEO_SECONDS_MAX}`}
            />
            <button
              type="button"
              className="video-step"
              disabled={busy || settings.seconds >= VIDEO_SECONDS_MAX}
              onClick={() => change({ seconds: settings.seconds + 1 })}
              title="One second longer"
              aria-label="One second longer"
            >
              +
            </button>
            <span>seconds</span>
          </span>
        </div>

        <div className="video-options">
          <label
            className="video-option"
            title="Slow down at the first and last slices; off moves at a constant speed"
          >
            <input
              type="checkbox"
              checked={settings.ease}
              disabled={busy}
              onChange={(event) => change({ ease: event.target.checked })}
            />
            Ease in and out at each end
          </label>
          <label
            className="video-option"
            title="Show Neuroglancer's scale bar at the bottom left"
          >
            <input
              type="checkbox"
              checked={settings.scaleBar}
              disabled={busy}
              onChange={(event) => change({ scaleBar: event.target.checked })}
            />
            Scale bar
          </label>
          <label
            className="video-option"
            title="Label each frame with its slice number at the bottom right"
          >
            <input
              type="checkbox"
              checked={settings.zLabel}
              disabled={busy}
              onChange={(event) => change({ zLabel: event.target.checked })}
            />
            Z = <i>N</i> label
          </label>
        </div>

        <div className="video-row video-actions">
          {busy ? (
            <>
              <span className="video-progress" aria-live="polite">
                Recording… {percent}%
              </span>
              <button
                type="button"
                onClick={props.onCancel}
                title="Stop recording; nothing is saved"
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={!props.enabled}
              onClick={props.onRecord}
              title="Choose where to save the video, then record it"
            >
              Record
            </button>
          )}
        </div>

        {props.message ? <p className="video-message">{props.message}</p> : null}
      </div>
    </>
  )
}
