import { useEffect, useRef, useState } from "react"
import type { ReactElement } from "react"
import {
  NeuroglancerViewer,
  useNeuroglancer,
} from "@janelia/react-neuroglancer"
import type { NeuroglancerViewerInstance } from "@janelia/react-neuroglancer"
import { parseHex, rgbToHex } from "@/lib/color"
import { fitToPane } from "@/lib/fit"
import {
  discardVideoFile,
  recordZSweep,
  RecordingCancelled,
  writeVideo,
} from "@/lib/recorder"
import { videoFileName } from "@/lib/zsweep"
import {
  ALL_CONTROLS_DEFAULTS,
  ALL_CONTROLS_PALETTE,
  appliesToLiveLayer,
  buildLayer,
  DEFAULT_LAYOUT,
  findByName,
  layerNames,
} from "@/lib/ngstate"
import {
  cameraApplied,
  cameraMoved,
  colorChanged,
  opacityChanged,
  recordingFinished,
  recordingProgress,
  recordingStarted,
  viewApplied,
  viewFitted,
  viewReported,
  visibilityChanged,
} from "@/state/actions"
import { useAppState, useDispatch } from "@/state/context"
import { layerDataset, zoomToPersist } from "@/state/selectors"

/**
 * Neuroglancer, and the wires that connect it to the store.
 *
 * The wires run in opposite directions and never meet:
 *
 *   controls  ->  buildLayer  ->  setState        what the user changes in the bar
 *   camera    ->  snapshot    ->  store  ->  URL  where the user has navigated to
 *
 * Keeping them one-way each is what stops a feedback loop: the push reacts to
 * `controls`, which the snapshot never writes, and the pull reacts to the snapshot,
 * which the push never reads.
 *
 * `initialState` is parsed once when the viewer mounts, so every later change has to
 * arrive through `setState`. That is the whole reason this component exists.
 */
export function ViewerPane(props: { origin: string }): ReactElement {
  const { dataset } = useAppState()

  // State rather than a ref: the sync below must not mount until there is a viewer for
  // it to subscribe to, and that means a render.
  const [viewer, setViewer] = useState<NeuroglancerViewerInstance | null>(null)

  return (
    <>
      <NeuroglancerViewer
        key={dataset.id ?? "none"}
        initialState={dataset.viewerState ?? undefined}
        onViewerInit={setViewer}
        className="ng"
        width="100%"
        height="100%"
      />
      {/* Split out so `useNeuroglancer` is never called with a null viewer: its store
          returns a fresh object from getSnapshot in that case, which React reports as an
          uncached snapshot and re-renders over. */}
      {viewer ? <ViewerSync viewer={viewer} origin={props.origin} /> : null}
    </>
  )
}

function ViewerSync(props: {
  viewer: NeuroglancerViewerInstance
  origin: string
}): null {
  const state = useAppState()
  const dispatch = useDispatch()
  // Only the snapshot comes from the wrapper. Layer changes land on live layers, and the
  // Z-slice scrub goes back through `viewer.state.restoreState` below -- not the wrapper's
  // `setState`, which rebuilds the coordinate space and drops the view into a corner.
  const { snapshot } = useNeuroglancer(props.viewer)

  const { controls, dataset } = state
  const layerTarget = layerDataset(state, props.origin)

  // What Neuroglancer currently has, one entry per channel. Compared before pushing, so
  // an unrelated render cannot cause a redundant update -- and so the layers already
  // inside `initialState` are not immediately pushed back on mount.
  const lastPushed = useRef<Array<Record<string, unknown>> | null>(null)

  // The dataset the cross-section has already been fitted for, so the fit happens once per
  // load and never fights the user's own zooming afterwards.
  const fittedFor = useRef<string | null>(null)

  useEffect(() => {
    // Seeded from the very state Neuroglancer parsed, not guessed. Assuming instead that
    // the first layers computed here must be what it already has is wrong whenever a
    // channel finishes converting between the mount and this effect's first run: the
    // difference would be diffed away silently and that channel would never appear.
    lastPushed.current = initialLayers(dataset.viewerState)
  }, [dataset.id, dataset.viewerState])

  useEffect(() => {
    if (!layerTarget) return
    const layers = layerTarget.channelNames.map((_, channel) =>
      buildLayer(controls, layerTarget, channel)
    )
    const previous = lastPushed.current

    if (previous === null || previous.length !== layers.length) {
      // No usable record of what Neuroglancer has -- adopt the current layers rather
      // than push a diff against a guess.
      lastPushed.current = layers
      return
    }
    lastPushed.current = layers

    // Applied per channel, and never by replacing a layer: replacing one makes
    // Neuroglancer re-resolve its data source and rebuild the coordinate space, which
    // comes back without dimensions and takes the camera with it.
    const names = layerNames(layerTarget.channelNames)
    for (let channel = 0; channel < layers.length; channel += 1) {
      const name = names[channel]
      const before = previous[channel]
      const after = layers[channel]
      if (JSON.stringify(before) === JSON.stringify(after)) continue

      // Nothing here is applied unless the rest of the layer is unchanged: a source or
      // geometry change needs a replacement, and applying half of it would leave
      // Neuroglancer showing one channel's data under another's settings.
      if (!appliesToLiveLayer(before, after)) continue

      if (before.visible !== after.visible) {
        // The layer's own flag, set the way Neuroglancer's layer bar sets it. Doing
        // this through the state would replace the layer.
        managedLayer(props.viewer, name)?.setVisible?.(
          after.visible === true
        )
      }

      if (
        before.opacity !== after.opacity &&
        typeof after.opacity === "number"
      ) {
        const live = opacityOf(props.viewer, name)
        if (live) live.value = after.opacity
      }

      if (
        before.volumeRenderingDepthSamples !== after.volumeRenderingDepthSamples
      ) {
        // Its validator throws outside [2, 2**21 - 1] and restoreState swallows that,
        // falling back to Neuroglancer's own default of 64 -- which is why the store
        // snaps this to a known ladder before it ever gets here.
        projectionSamplesOf(props.viewer, name)?.restoreState(
          after.volumeRenderingDepthSamples
        )
      }

      if (before.volumeRendering !== after.volumeRendering) {
        // Neuroglancer registers and disposes the volume-rendering render layer in
        // reaction to this trackable, so setting it is the whole toggle -- the layer
        // itself, its data source and the camera are untouched. restoreState rather than
        // `.value` because the trackable parses the mode name we already build.
        volumeRenderingModeOf(props.viewer, name)?.restoreState(
          after.volumeRendering
        )
      }

      const live = shaderControlsOf(props.viewer, name)
      if (live) live.restoreState(after.shaderControls)
    }
  }, [controls, layerTarget, props.viewer])

  useEffect(() => {
    // The layout and the "All controls" palette, so the bar's buttons show what is really
    // on screen, including changes made with Neuroglancer's own controls. A custom layout
    // is an object rather than a name, and reads as null.
    const raw = snapshot.raw ?? {}
    const palette = allControlsPalette(raw)
    dispatch(
      viewReported(
        typeof raw.layout === "string" ? raw.layout : null,
        palette !== null && palette.visible !== false
      )
    )

    const position = snapshot.position
    // `snapshot.zoom` is unusable: the hook reads `navigationState.zoomFactor`, which
    // Neuroglancer's state JSON does not have, and `false ?? …` does not fall through
    // because `??` only reacts to null and undefined. The scale is in the raw state.
    const zoom = (snapshot.raw ?? {}).crossSectionScale
    if (!position && typeof zoom !== "number") return
    dispatch(
      cameraMoved(
        position && position.length >= 3
          ? [position[0], position[1], position[2]]
          : null,
        typeof zoom === "number" ? zoom : null
      )
    )
  }, [dispatch, snapshot])

  // The current controls and dataset, for the read-back below. Held in a ref so that
  // effect can depend on the snapshot alone (see there for why).
  const now = {
    controls,
    layerTarget,
    raw: snapshot.raw,
    camera: state.camera,
    recording: state.recording,
    name: state.launch.title ?? state.source.name,
  }
  const latest = useRef(now)
  useEffect(() => {
    latest.current = now
  })

  // Color, visibility and opacity changed in Neuroglancer's own panels (the "All controls"
  // palette, the layer bar, the rendering tab) have to reach the store, or the bar keeps
  // showing stale values -- and its next push would put the old ones back.
  //
  // Runs only when the snapshot changes. If it also ran when the controls changed, a
  // change made in the bar would be compared against the snapshot from BEFORE that change
  // reached Neuroglancer, look like a change made inside Neuroglancer, and be reverted.
  //
  // Layers are matched by name rather than position, so a reordered layer list cannot
  // edit the wrong channel. `lastPushed` is brought up to date before dispatching, so the
  // push effect sees nothing new and stays quiet; otherwise it would push the value
  // straight back, and a shader-control push resets every control at once -- undoing,
  // say, a contrast the user had just set in the same panel.
  useEffect(() => {
    const { controls: current, layerTarget: target } = latest.current
    const layers = (snapshot.raw ?? {}).layers
    if (!Array.isArray(layers) || !target) return

    let visible: boolean[] | null = null
    layerNames(target.channelNames).forEach((name, channel) => {
      const layer = layers.find(
        (candidate: unknown) =>
          (candidate as { name?: unknown } | null)?.name === name
      ) as LayerJson | undefined
      if (!layer) return
      const pushed = lastPushed.current?.[channel]
      const remember = (fields: Record<string, unknown>) => {
        if (pushed && lastPushed.current) {
          lastPushed.current[channel] = { ...lastPushed.current[channel], ...fields }
        }
      }

      const rgb =
        typeof layer.shaderControls?.hue === "string"
          ? parseHex(layer.shaderControls.hue)
          : null
      if (rgb) {
        const color = rgbToHex(...rgb)
        if (color !== current.colors[channel]?.toLowerCase()) {
          remember({
            shaderControls: {
              ...(pushed?.shaderControls as Record<string, unknown>),
              hue: color,
            },
          })
          dispatch(colorChanged(channel, color))
        }
      }

      // Only for a channel whose data is ready. A channel still converting is hidden in
      // Neuroglancer on purpose, whatever the user asked for, and reading that back would
      // turn off a channel the user wants to see the moment it lands. Neuroglancer omits
      // `visible` from a shown layer's JSON, so absent means shown.
      if (target.ready[channel]) {
        const shown = layer.visible !== false
        if (shown !== (current.visible[channel] !== false)) {
          visible ??= current.visible.map((value) => value !== false)
          visible[channel] = shown
          remember({ visible: shown })
        }
      }

      // Skipped when absent rather than guessed: Neuroglancer's own default is 0.5, and
      // adopting that would halve a channel the user never touched.
      if (typeof layer.opacity === "number") {
        const known = current.opacity[channel] ?? 1
        if (Math.abs(layer.opacity - known) > 1e-6) {
          remember({ opacity: layer.opacity })
          dispatch(opacityChanged(channel, layer.opacity))
        }
      }
    })
    if (visible) dispatch(visibilityChanged(visible))
  }, [snapshot, dispatch])

  // The one place a control reaches the viewer's pose. Driven by `pendingPosition`, which
  // only the Z-slice slider sets, so this never fires in reaction to the viewer's own
  // movement -- the snapshot effect above reads that, and reading is all it does.
  //
  // `viewer.state.restoreState` is a PARTIAL restore: it only touches the keys the object
  // carries, so passing `{ position }` moves the camera and leaves `dimensions`, the layers
  // and the scales exactly as they were. The wrapper's `setState` does not -- it rebuilds
  // the coordinate space, which returns without dimensions and collapses the view into a
  // corner, dead to further input. This is the documented way to move a live viewer.
  const { pendingPosition } = state.camera
  useEffect(() => {
    if (!pendingPosition) return
    try {
      props.viewer.state.restoreState({ position: pendingPosition })
    } finally {
      // Cleared whether or not the push took, so a rejected apply cannot wedge the slider
      // with a pending position that is retried on every render.
      dispatch(cameraApplied())
    }
  }, [pendingPosition, props.viewer, dispatch])

  // A layout or palette change from the bar's buttons. Applied with the same partial
  // restore as the camera, so only the keys given change. Driven by `view.request`, which
  // only the bar sets, so the viewer's own reports can never trigger it.
  const { request } = state.view
  useEffect(() => {
    if (!request) return
    const { raw } = latest.current
    // Measured before the change, so the refit below can tell when the panels have
    // actually been laid out again.
    const before = renderedPanelSize()
    try {
      if (request.kind === "layout") {
        props.viewer.state.restoreState({ layout: request.layout })
      } else {
        // Sent with the palette's current settings and only `visible` flipped. Anything
        // left out would be reset to Neuroglancer's defaults, moving a palette the user
        // had rearranged back to where it started.
        const current = allControlsPalette(raw ?? {}) ?? ALL_CONTROLS_DEFAULTS
        props.viewer.state.restoreState({
          toolPalettes: {
            [ALL_CONTROLS_PALETTE]: { ...current, visible: request.open },
          },
        })
      }
    } finally {
      // Cleared whether or not it took, so a rejected change cannot be retried forever.
      dispatch(viewApplied())
    }

    // Both changes resize the slice's panel: a new layout gives it a different share of
    // the viewer, and the palette takes width from the right or gives it back. Neuroglancer
    // lays the panels out again a frame or more later, so wait until the panel's size has
    // changed, then fit the slice to it. Not done inside the effect's lifetime: clearing
    // the request above re-runs this effect, and its cleanup would cancel the wait.
    const size = dataset.dims?.size
    if (!size) return
    const viewer = props.viewer
    let frames = 0
    const refit = () => {
      const panel = renderedPanelSize()
      const settled =
        panel !== null &&
        (before === null ||
          panel.width !== before.width ||
          panel.height !== before.height)
      if (!settled && ++frames < REFIT_MAX_FRAMES) {
        requestAnimationFrame(refit)
        return
      }
      // A zoom the user chose is theirs to keep; only the fitted default follows the
      // panel. Read now rather than at the click, in case they zoomed meanwhile.
      const { camera } = latest.current
      if (zoomToPersist(camera.zoom, camera.defaultZoom) !== null) return
      if (!panel) return
      const scale = fitToPane(size, panel.width, panel.height)
      if (scale === null) return
      try {
        viewer.state.restoreState({ crossSectionScale: scale })
        dispatch(viewFitted(scale))
      } catch {
        // As on load: the slice is merely at a less ideal zoom.
      }
    }
    requestAnimationFrame(refit)
  }, [request, dataset.dims, props.viewer, dispatch])

  // A Z-sweep video, asked for by the bar. Started here because only this component holds
  // the viewer. Run outside the effect's lifetime: RECORDING_STARTED changes the status this
  // effect watches, and a cleanup tied to it would cut the recording short.
  const { status: recordingStatus } = state.recording
  useEffect(() => {
    if (recordingStatus !== "requested") return
    const size = dataset.dims?.size
    if (!size) {
      dispatch(recordingFinished("There is no volume to record yet."))
      return
    }
    dispatch(recordingStarted())
    const { recording, name } = latest.current
    void (async () => {
      let message: string | null = null
      try {
        const result = await recordZSweep(props.viewer, {
          resolution: recording.resolution,
          seconds: recording.seconds,
          ease: recording.ease,
          scaleBar: recording.scaleBar,
          zLabel: recording.zLabel,
          size,
          onProgress: (fraction) => dispatch(recordingProgress(fraction)),
          isCancelled: () => latest.current.recording.cancelRequested,
        })
        await writeVideo(result.blob, recording.target, videoFileName(name))
        const stalled = result.stalledFrames
        if (stalled > 0) {
          const frames = stalled === 1 ? "1 frame was" : `${stalled} frames were`
          message = `${frames} saved before all their data had loaded.`
        }
      } catch (err) {
        // Nothing worth keeping was written; don't leave an empty file behind.
        await discardVideoFile(recording.target)
        if (!(err instanceof RecordingCancelled)) {
          const reason = err instanceof Error ? err.message : String(err)
          message = `Recording failed: ${reason}`
        }
      } finally {
        dispatch(recordingFinished(message))
      }
    })()
  }, [recordingStatus, dataset.dims, props.viewer, dispatch])

  // On load, open the XY cross-section fitted to its pane rather than at a fixed guess, so
  // the slice fills the panel devoted to it. Done here, not in `buildViewerState`, because
  // only the mounted DOM knows the pane's pixel size; through the same partial restore as
  // the scrub, so it moves only the scale. Skipped when the launch URL pins a zoom -- a
  // shared link is entitled to keep the view its author chose -- and run once per dataset.
  useEffect(() => {
    if (!dataset.id || !dataset.dims) return
    if (fittedFor.current === dataset.id) return
    if (state.launch.zoom != null) {
      fittedFor.current = dataset.id
      return
    }
    // Every dataset mounts a fresh viewer, which opens in the default layout.
    const scale = fitCrossSectionScale(dataset.dims.size, DEFAULT_LAYOUT)
    if (scale === null) return // pane not measurable yet; retried on the next render
    fittedFor.current = dataset.id
    try {
      props.viewer.state.restoreState({ crossSectionScale: scale })
      // Recorded as the default so the URL writer leaves zoom out until the user moves off
      // it. restoreState alone would not tell it apart from a zoom the user chose.
      dispatch(viewFitted(scale))
    } catch {
      // A viewer that will not take a partial restore keeps its built-in scale; the slice
      // is merely at a less ideal zoom, which is not worth surfacing.
    }
  }, [dataset.id, dataset.dims, state.launch.zoom, props.viewer, dispatch])

  return null
}

/**
 * The `crossSectionScale` -- voxels per pixel -- at which the whole in-plane slice just
 * fits the XY pane in the given layout. A small margin keeps the slice clear of the panel
 * borders rather than clipped by them. Null when the pane cannot be measured yet, so the
 * caller retries.
 *
 * An estimate from the viewer's area, for the fit on load, when Neuroglancer may not have
 * drawn its panels yet. Later refits measure the drawn panel instead (`renderedPanelSize`).
 */
/** How many frames a refit waits for Neuroglancer to lay its panels out again. */
const REFIT_MAX_FRAMES = 30

/**
 * The share of the viewer's width and height the XY pane gets in each layout. Anything
 * not listed is treated as a single panel.
 */
const XY_PANE_SHARE: Record<string, [number, number]> = {
  "4panel": [0.5, 0.5],
  "4panel-alt": [0.5, 0.5],
  "xy-3d": [0.5, 1],
}

function fitCrossSectionScale(
  size: { x: number; y: number },
  layout: string
): number | null {
  // The viewer area, or the window if it has not been laid out yet -- so a zero measurement
  // does not leave the fit permanently unrun, since the effect will not retry on its own.
  const rect = document.querySelector(".viewer-area")?.getBoundingClientRect()
  const areaWidth = rect && rect.width > 0 ? rect.width : window.innerWidth
  const areaHeight = rect && rect.height > 0 ? rect.height : window.innerHeight
  const [widthShare, heightShare] = XY_PANE_SHARE[layout] ?? [1, 1]
  return fitToPane(size, areaWidth * widthShare, areaHeight * heightShare)
}

/**
 * The size of the first panel Neuroglancer has drawn, or null if none is drawn yet. In
 * the single-slice layout that is the XY panel; in the multi-panel layouts every panel is
 * the same size, so the first one stands for the XY panel as well.
 */
function renderedPanelSize(): { width: number; height: number } | null {
  const panel = document.querySelector(
    ".viewer-area .neuroglancer-rendered-data-panel"
  )
  const rect = panel?.getBoundingClientRect()
  return rect && rect.width > 0 && rect.height > 0
    ? { width: rect.width, height: rect.height }
    : null
}

/** The "All controls" palette's settings in a viewer state, or null if it has none. */
function allControlsPalette(
  raw: Record<string, unknown>
): Record<string, unknown> | null {
  const palettes = raw.toolPalettes as Record<string, unknown> | undefined
  const palette = palettes?.[ALL_CONTROLS_PALETTE]
  return palette && typeof palette === "object"
    ? (palette as Record<string, unknown>)
    : null
}

/** The layers inside a viewer state JSON string, or null if there is no reading it. */
function initialLayers(
  viewerState: string | null
): Array<Record<string, unknown>> | null {
  if (!viewerState) return null
  try {
    const { layers } = JSON.parse(viewerState) as { layers?: unknown }
    return Array.isArray(layers)
      ? (layers as Array<Record<string, unknown>>)
      : null
  } catch {
    return null
  }
}

/**
 * One of Neuroglancer's managed layers, or null if it cannot be reached.
 *
 * These go through Neuroglancer's internals rather than the wrapper's API, because the
 * wrapper only offers whole-state restore, and a whole-state restore is what breaks the
 * camera. Defensive at every step: an upgrade that moves any of this returns null, and
 * the change is simply not applied rather than applied destructively.
 *
 * Found by name, never by position: the user can reorder layers in Neuroglancer's layer
 * bar, after which a channel's index no longer points at its layer, and the bar's change
 * would land on another channel. Names come from `layerNames`, so they are unique.
 */
function managedLayer(
  viewer: NeuroglancerViewerInstance,
  name: string
): ManagedLayer | null {
  const layers = (
    viewer as { layerManager?: { managedLayers?: ManagedLayer[] } }
  ).layerManager?.managedLayers
  return findByName(layers, name)
}

/** The parts of one layer's state JSON, as Neuroglancer reports it, that the bar mirrors. */
interface LayerJson {
  name?: unknown
  visible?: unknown
  opacity?: unknown
  shaderControls?: { hue?: unknown }
}

interface ManagedLayer {
  name?: unknown
  setVisible?: (visible: boolean) => void
  layer?: {
    shaderControlState?: unknown
    opacity?: { value?: unknown }
    volumeRenderingMode?: { restoreState?: unknown }
    volumeRenderingDepthSamplesTarget?: { restoreState?: unknown }
  } | null
}

/**
 * The live opacity of one channel's layer. Neuroglancer's own control, the one its layer
 * bar and its JSON state use, so setting it cannot disagree with what the user sees in
 * the rendering tab.
 */
function opacityOf(
  viewer: NeuroglancerViewerInstance,
  name: string
): { value: number } | null {
  const opacity = managedLayer(viewer, name)?.layer?.opacity
  return typeof opacity?.value === "number"
    ? (opacity as { value: number })
    : null
}

/** How finely the live layer's 3D projection samples the volume. */
function projectionSamplesOf(
  viewer: NeuroglancerViewerInstance,
  name: string
): { restoreState: (json: unknown) => void } | null {
  const target = managedLayer(viewer, name)?.layer
    ?.volumeRenderingDepthSamplesTarget
  return typeof target?.restoreState === "function"
    ? (target as { restoreState: (json: unknown) => void })
    : null
}

/** The live 3D-projection mode of one channel's layer. */
function volumeRenderingModeOf(
  viewer: NeuroglancerViewerInstance,
  name: string
): { restoreState: (json: unknown) => void } | null {
  const mode = managedLayer(viewer, name)?.layer?.volumeRenderingMode
  return typeof mode?.restoreState === "function"
    ? (mode as { restoreState: (json: unknown) => void })
    : null
}

/**
 * The live shader controls for one channel's layer. `ShaderControlState.restoreState`
 * takes the same `shaderControls` object we already build, resets each control, and
 * applies what it finds -- without touching the layer, its source, or the coordinate
 * space.
 */
function shaderControlsOf(
  viewer: NeuroglancerViewerInstance,
  name: string
): { restoreState: (json: unknown) => void } | null {
  const state = managedLayer(viewer, name)?.layer?.shaderControlState as
    { restoreState?: (json: unknown) => void } | undefined
  return typeof state?.restoreState === "function"
    ? (state as { restoreState: (json: unknown) => void })
    : null
}
