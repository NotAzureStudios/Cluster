import { lazy, useEffect, useState } from "react";
import { LazyFeatureBoundary } from "./components/FeatureBoundary";
import { SecurityPinHost } from "./components/SecurityPinHost";
import { ReauthenticationHost } from "./components/ReauthenticationHost";
import { AccessibilityManager } from "./components/AccessibilityManager";
import { ClusterDialogHost } from "./components/ClusterDialogHost";
import { ClusterMenuHost } from "./components/ClusterMenuHost";
import { ClusterToasts } from "./components/ClusterToasts";
import { desktopSignInChallenge } from "./features/auth/desktop-sign-in";
import { openItemIdFromHash } from "./features/library/open-item";
import { shareTokenFromPath } from "./features/sharing/share-client";
import { loadPortalContext, portalDecision, type PortalContext } from "./features/portal/portal-context";

const ClusterApplication = lazy(
  () => import("./features/application/ClusterApplication"),
);
const PortalApp = lazy(() => import("./features/portal/PortalApp"));
const SharePage = lazy(() => import("./features/sharing/SharePage"));
const DesktopSignInPage = lazy(() => import("./features/auth/DesktopSignInPage"));
const OpenItemPage = lazy(() => import("./features/library/OpenItemPage"));

/** Studio members get Cluster. Contractors, clients and guests, and anyone on
 *  a portal address, get the external portal. A share link opens just what was
 *  shared, and a Library item in its own tab opens just that item. */
function useShell() {
  const sharePage = window.location.pathname.startsWith("/share/");
  const shareToken = shareTokenFromPath();
  const [shell, setShell] = useState<{ kind: "loading" | "studio" } | { kind: "share"; token: string } | { kind: "portal" | "item" | "desktop"; context: PortalContext }>(() => shareToken ? { kind: "share", token: shareToken } : { kind: sharePage ? "studio" : "loading" });
  useEffect(() => {
    if (sharePage || shareToken) return;
    let live = true;
    loadPortalContext().then((context) => {
      if (!live) return;
      const decision = portalDecision(context);
      if (decision.kind === "redirect") window.location.replace(decision.url);
      else setShell(decision.kind === "portal" ? { kind: "portal", context } : desktopSignInChallenge() ? { kind: "desktop", context } : openItemIdFromHash() ? { kind: "item", context } : { kind: "studio" });
    }).catch(() => { if (live) setShell({ kind: "studio" }); });
    return () => { live = false; };
  }, []);
  return shell;
}

export default function App() {
  const shell = useShell();
  // Cluster's own screens scroll inside themselves; the portal is a page, and the window scrolls it.
  const page = shell.kind === "portal";
  useEffect(() => { document.documentElement.toggleAttribute("data-scrolls", page); }, [page]);
  if (shell.kind === "loading") return null;
  return (
    <>
      <a className="skip-link-v204" href="#cluster-main-content" onClick={() => {
        requestAnimationFrame(() => document.getElementById("cluster-main-content")?.focus());
      }}>Skip to main content</a>
      <AccessibilityManager />
      <LazyFeatureBoundary label={shell.kind === "studio" ? "Cluster workspace" : "Portal"}>
        {shell.kind === "share" ? <SharePage token={shell.token} /> : shell.kind === "portal" ? <PortalApp initialContext={shell.context} /> : shell.kind === "desktop" ? <DesktopSignInPage initialContext={shell.context} /> : shell.kind === "item" ? <OpenItemPage initialContext={shell.context} /> : <ClusterApplication />}
      </LazyFeatureBoundary>
      <SecurityPinHost />
      <ReauthenticationHost />
      <ClusterMenuHost />
      <ClusterDialogHost />
      <ClusterToasts />
    </>
  );
}
