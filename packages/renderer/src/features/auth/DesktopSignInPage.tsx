import { useEffect, useState } from "react";
import { api, apiErrorText } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { applyPortalTheme } from "../portal/portal-theme";
import { loadPortalContext, type PortalContext } from "../portal/portal-context";
import "../portal/portal.css";
import { LoginScreen, type AuthConfig } from "./AuthScreens";
import { desktopSignInChallenge } from "./desktop-sign-in";

/** Signs the desktop app in as whoever is signed in here, once they say so. */
export default function DesktopSignInPage({ initialContext }: { initialContext: PortalContext }) {
  const [context, setContext] = useState(initialContext);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [challenge] = useState(desktopSignInChallenge);
  const [busy, setBusy] = useState(false), [sent, setSent] = useState(false), [error, setError] = useState("");
  const user = context.user, signedIn = Boolean(user);
  const loadConfig = () => void api<AuthConfig>("/api/auth/config").then(setAuthConfig).catch(() => undefined);
  useEffect(() => { applyPortalTheme(); document.title = `Sign in · ${context.studioName}`; }, [context.studioName]);
  useEffect(() => { document.documentElement.style.setProperty("--accent", context.colors?.primary || "#57c1ff"); }, [context.colors?.primary]);
  useEffect(() => { if (!signedIn) loadConfig(); }, [signedIn]);

  async function open() {
    setBusy(true); setError("");
    try {
      // Settles which session the request below belongs to.
      await api("/api/me");
      const { code } = await api<{ code: string }>("/api/auth/desktop-session-code", { method: "POST", body: JSON.stringify({ challenge }), skipCacheInvalidation: true });
      window.location.href = `cluster://sign-in/${code}`;
      setSent(true);
    } catch (reason) { setError(apiErrorText(reason)); }
    finally { setBusy(false); }
  }

  if (!user) return <div className="portal portal--signin"><LoginScreen config={authConfig} studioName={context.studioName} studioLogoUrl={context.studioLogoUrl} onLogin={() => void loadPortalContext().then(setContext)} onRetryConfig={loadConfig} /></div>;
  return <div className="portal portal--notice"><main>
    {context.studioLogoUrl ? <img className="portal__notice-logo" src={context.studioLogoUrl} alt={context.studioName} /> : null}
    <h1>{sent ? "Back to Cluster" : "Sign in to the desktop app?"}</h1>
    <p>{sent ? "You can close this tab." : `You'll be signed in as ${user.name}.`}</p>
    {error ? <p role="alert">{error}</p> : null}
    <div className="portal__notice-actions"><ClusterButton unstyled className={`portal__link-button${sent ? " is-quiet" : ""}`} busy={busy} disabled={busy} onClick={() => void open()}>{sent ? "Open it again" : "Sign in"}</ClusterButton></div>
  </main></div>;
}
