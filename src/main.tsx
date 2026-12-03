import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "@/App"
import { StoreProvider } from "@/state/store"
import "@/index.css"

/**
 * Everything this viewer needs -- service workers, OPFS, SharedArrayBuffer -- is gated
 * behind a secure context, and browsers report the absence by simply not defining the
 * API. Checking in this order means the message names the actual cause instead of
 * blaming the browser, because the most common cause by far is a plain-HTTP origin
 * that is not `localhost`.
 */
function unsupportedReason(): string | null {
  if (!window.isSecureContext) {
    return (
      `${location.origin} is not a secure context, so the browser hides service ` +
      `workers, OPFS and SharedArrayBuffer -- all of which this viewer needs. ` +
      `Only https:// and http://localhost qualify; a bare IP over http does not. ` +
      `Either browse via http://localhost (an "ssh -L 3000:localhost:3000" tunnel ` +
      `keeps the origin on localhost), or serve over HTTPS with "npm run dev:https".`
    )
  }
  if (!("serviceWorker" in navigator)) {
    return (
      "This browser does not expose navigator.serviceWorker, which is the only way " +
      "to feed Neuroglancer local data. Note that Firefox disables service workers " +
      "in Private Browsing windows."
    )
  }
  if (typeof navigator.storage?.getDirectory !== "function") {
    return (
      "This browser has no OPFS support (navigator.storage.getDirectory), which is " +
      "where converted volumes are stored. Chrome 108+, Edge 108+ or Firefox 111+ " +
      "are required."
    )
  }
  // Safari ships OPFS with only the worker-side createSyncAccessHandle(), and no async
  // createWritable() at all. Every metadata and marker file goes through the latter, so
  // the first write fails -- and it fails deep inside a conversion, after a download and
  // a decode, leaving a half-written tree behind. Checked on the prototype rather than
  // by attempting a write, so the answer arrives before any of that work starts.
  if (
    typeof FileSystemFileHandle === "undefined" ||
    typeof FileSystemFileHandle.prototype.createWritable !== "function"
  ) {
    return (
      "This browser's Origin Private File System does not support createWritable(), " +
      "which is how converted volumes are written to it. Safari is the usual cause: " +
      "it provides only the worker-side createSyncAccessHandle(). Chrome or Edge " +
      "108+, or Firefox 111+, are required."
    )
  }
  if (typeof SharedArrayBuffer === "undefined") {
    return (
      "SharedArrayBuffer is unavailable, so the H.265 decoder cannot start. The " +
      "server must send Cross-Origin-Opener-Policy: same-origin and " +
      "Cross-Origin-Embedder-Policy: require-corp on every response."
    )
  }
  return null
}

// Neuroglancer reads data only over http/https/gs/s3, so a service worker acting as a
// virtual origin is the only way to feed it data from OPFS without patching it. The
// worker must be controlling this page BEFORE the viewer mounts, because Neuroglancer's
// chunk fetches come from a dedicated worker whose interception depends on this client
// being controlled.
async function registerServiceWorker(): Promise<void> {
  const reason = unsupportedReason()
  if (reason) throw new Error(reason)

  await navigator.serviceWorker.register("/sw.js", { scope: "/" })
  await navigator.serviceWorker.ready
  if (!navigator.serviceWorker.controller) {
      // Registering installs /sw.js, whose activate handler calls `self.clients.claim()`,
      // but `serviceWorker.ready` may return before that has happened, so
      // `serviceWorker.controller` may not yet be set. The standard fix is to reload the
      // page once, which is cheap because nothing has been ingested yet. It also handles
      // Shift+Reload, which bypasses the service worker on purpose.
    location.reload()
  }
}

const root = createRoot(document.getElementById("root")!)

registerServiceWorker().then(
  () =>
    root.render(
      <StrictMode>
        <StoreProvider>
          <App />
        </StoreProvider>
      </StrictMode>
    ),
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    root.render(
      <div className="fatal" role="alert">
        <h1>Cannot start</h1>
        <p>{message}</p>
      </div>
    )
  }
)
