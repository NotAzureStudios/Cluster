import { useCallback, useEffect, useState } from "react";
import { api, ApiError, isApiNetworkFailure } from "../../core/api";
import { rememberedSession } from "../../core/offline-session";
import { canUseTool } from "../../core/permissions";
import { ClusterButton } from "../../components/ClusterButton";
import { LoginScreen, type AuthConfig } from "../auth/AuthScreens";
import { FormWindow } from "../forms/FormEditor";
import { NoteWindow } from "../notes/NoteWindow";
import { DeckWindow } from "../decks/DeckWindow";
import { GridWindow } from "../grids/GridWindow";
import { PaletteWindow } from "../palettes/PaletteWindow";
import { applyPortalTheme } from "../portal/portal-theme";
import { loadPortalContext, type PortalContext } from "../portal/portal-context";
import "../portal/portal.css";
import "./library-workspace.css";
import "./library-page.css";
import "./library-shell.css";
import type { LibraryItem } from "./library-types";
import { LibraryViewerModal } from "./LibraryMediaPreview";
import { itemHash, openItemIdFromHash, openItemMoment } from "./open-item";

/** One Library item in a tab of its own. */
export default function OpenItemPage({ initialContext }: { initialContext: PortalContext }) {
  const [context, setContext] = useState(initialContext);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [item, setItem] = useState<LibraryItem | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState("");
  const [id] = useState(openItemIdFromHash);
  const [moment] = useState(openItemMoment);
  useEffect(() => { applyPortalTheme(); }, []);
  // A different address in this tab is a different page.
  useEffect(() => { const reload = () => window.location.reload(); window.addEventListener("hashchange", reload); return () => window.removeEventListener("hashchange", reload); }, []);
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--accent", context.colors?.primary || "#57c1ff");
    root.setProperty("--accent-2", context.colors?.secondary || "#8ae7ff");
  }, [context.colors?.primary, context.colors?.secondary]);
  const signedIn = Boolean(context.user);
  useEffect(() => {
    if (!signedIn) { void api<AuthConfig>("/api/auth/config").then(setAuthConfig).catch(() => undefined); return; }
    void (async () => {
      // Who's asking comes first: it settles the session that later requests belong to.
      const me = await api<{ user: Parameters<typeof canUseTool>[0] }>("/api/me").catch((reason) => {
        const last = isApiNetworkFailure(reason) ? rememberedSession<{ user: Parameters<typeof canUseTool>[0] }>() : null;
        if (last) return last;
        throw reason;
      });
      const next = await api<LibraryItem>(`/api/library/${encodeURIComponent(id!)}`);
      if (next.type === "folder") { window.location.replace(`/?inspect=library-item:${next.id}#library`); return; }
      const address = itemHash({ ...next, matchSeconds: moment });
      if (address !== window.location.hash) { window.location.replace(`/${address}`); return; }
      setCanEdit(canUseTool(me.user, "library", "edit"));
      setItem(next);
    })().catch((reason) => setError(reason instanceof ApiError && (reason.status === 403 || reason.status === 404) ? "This item isn't here anymore, or it isn't shared with you." : reason instanceof ApiError ? reason.userMessage : "That couldn't be opened."));
  }, [signedIn, id, moment]);
  useEffect(() => { document.title = `${item?.title || "Library"} · ${context.studioName}`; }, [item?.title, context.studioName]);
  // A tab opened from the Library closes; one opened from a link has the Library to go to.
  const leave = useCallback(() => { window.close(); window.setTimeout(() => window.location.replace("/#library"), 80); }, []);

  if (!signedIn) return <div className="portal portal--signin"><LoginScreen config={authConfig} studioName={context.studioName} studioLogoUrl={context.studioLogoUrl} onLogin={() => void loadPortalContext().then(setContext)} onRetryConfig={() => void api<AuthConfig>("/api/auth/config").then(setAuthConfig)} /></div>;
  if (error) return <div className="portal portal--notice"><main><h1>Can't open this</h1><p>{error}</p><div className="portal__notice-actions"><ClusterButton variant="primary" onClick={() => window.location.replace("/#library")}>Open the Library</ClusterButton></div></main></div>;
  if (!item) return null;
  if (item.type === "note") return <NoteWindow id={item.id} canEdit={canEdit} closeLabel="Library" onClose={leave} onDelete={leave} />;
  if (item.type === "deck") return <DeckWindow id={item.id} canEdit={canEdit} closeLabel="Library" onClose={leave} onDelete={leave} />;
  if (item.type === "grid") return <GridWindow id={item.id} canEdit={canEdit} closeLabel="Library" onClose={leave} onDelete={leave} />;
  if (item.type === "palette") return <PaletteWindow id={item.id} closeLabel="Library" onClose={leave} onDelete={leave} />;
  if (item.type === "form" && item.originRef) return <FormWindow formId={item.originRef} closeLabel="Library" onClose={leave} />;
  return <LibraryViewerModal item={item} startSeconds={moment} ownTab onClose={leave} />;
}
