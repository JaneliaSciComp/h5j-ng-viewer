import type { ReactElement } from "react"

/**
 * Two buttons for Neuroglancer's own chrome: switching between one XY slice and four
 * panels, and showing or hiding its "All controls" palette.
 *
 * Both show what is really on screen rather than what was last clicked: the viewer
 * reports its layout and the palette's visibility, so a change made with Neuroglancer's
 * own controls is reflected here too. As elsewhere in the bar, each tooltip names what
 * the next click will do.
 */
export function ViewControls(props: {
  /** True while one XY slice fills the viewer. */
  singlePanel: boolean
  toolsOpen: boolean
  /** False until a viewer is mounted, when neither button has anything to act on. */
  enabled: boolean
  onToggleLayout: () => void
  onToggleTools: () => void
}): ReactElement {
  const layoutAction = props.singlePanel
    ? "Show four panels"
    : "Show only the XY slice"
  const toolsAction = props.toolsOpen
    ? "Hide Neuroglancer's 'all controls' panel"
    : "Show Neuroglancer's 'all controls' panel"

  return (
    <span className="view-controls">
      <button
        type="button"
        className="icon-button"
        disabled={!props.enabled}
        onClick={props.onToggleLayout}
        title={layoutAction}
        aria-label={layoutAction}
      >
        <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
          {props.singlePanel ? (
            <path
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              d="M2.5 2.5h6v6h-6zM11.5 2.5h6v6h-6zM2.5 11.5h6v6h-6zM11.5 11.5h6v6h-6z"
            />
          ) : (
            <rect
              x="2.5"
              y="2.5"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
            />
          )}
        </svg>
      </button>

      <button
        type="button"
        className="icon-button"
        disabled={!props.enabled}
        aria-pressed={props.toolsOpen}
        onClick={props.onToggleTools}
        title={toolsAction}
        aria-label={toolsAction}
      >
        <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            d="M3 5h14M3 10h14M3 15h14"
          />
          <circle cx="7" cy="5" r="1.9" fill="currentColor" />
          <circle cx="13" cy="10" r="1.9" fill="currentColor" />
          <circle cx="9" cy="15" r="1.9" fill="currentColor" />
        </svg>
      </button>
    </span>
  )
}
