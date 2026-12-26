import { initializePerformanceMonitoring, recordReactRender } from "./core/performance";
import { initializeRendererCapabilities } from "./core/render-capabilities";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { installGlobalClientIncidentHandlers } from "./core/client-incidents";
import { installStaleChunkRecovery } from "./core/stale-chunk-recovery";
import { installClockPreference } from "./core/date-time-preferences";
import "./styles.css";

export type ClusterRendererHost = "web" | "desktop";
export type ClusterRendererMountOptions = { host?: ClusterRendererHost };

let runtimeInitialized = false;

function initializeRendererRuntime(host: ClusterRendererHost) {
  if (runtimeInitialized) return;
  runtimeInitialized = true;
  document.documentElement.dataset.rendererHost = host;
  document.documentElement.dataset.runtime = host;
  if (host === "web") document.documentElement.dataset.platform = "web";
  initializeRendererCapabilities(host);
  initializePerformanceMonitoring();
  installGlobalClientIncidentHandlers();
  installStaleChunkRecovery();
  installClockPreference();
  ignoreStrayFileDrops();
  if (host === "desktop") {
    void import("./core/desktop").then((desktop) => {
      desktop.installNativeCapabilityTransport();
      desktop.initializeDesktopRuntime();
      desktop.installDesktopDeepLinkRouting();
    }).catch(() => undefined);
  }
}

/** A file let go outside a drop area would otherwise replace the page. */
function ignoreStrayFileDrops() {
  for (const type of ["dragover", "drop"] as const) window.addEventListener(type, (event) => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "none";
  });
}

/** Inside the Cluster desktop app, whose own sidebar replaces the web one. */
function markEmbeddedHost() {
  if (typeof window === "undefined") return;
  if (new URLSearchParams(window.location.search).get("embed") === "desktop") document.documentElement.dataset.embed = "desktop";
}

function rendererHostFromEnvironment(): ClusterRendererHost {
  if (typeof window === "undefined") return "web";
  if (new URLSearchParams(window.location.search).get("clusterDesktop") === "1") return "desktop";
  return window.clusterDesktop ? "desktop" : "web";
}

export function mountClusterRenderer(element: HTMLElement, options: ClusterRendererMountOptions = {}) {
  markEmbeddedHost();
  const host = options.host || rendererHostFromEnvironment();
  initializeRendererRuntime(host);
  const root = ReactDOM.createRoot(element);
  root.render(
    <React.StrictMode>
      <AppErrorBoundary>
        <React.Profiler id="ClusterApp" onRender={recordReactRender}>
          <App />
        </React.Profiler>
      </AppErrorBoundary>
    </React.StrictMode>,
  );
  return () => root.unmount();
}

export { App };
