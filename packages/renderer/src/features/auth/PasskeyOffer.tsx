import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterModal } from "../../components/ClusterModal";
import { LibraryIcon } from "../../components/LibraryIcon";
import { api } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { PASSKEY_OFFER_FLAG, addPasskey, passkeyOfferDismissedKey } from "../../core/passkeys";
import { platformPasskeyAvailable } from "../../core/webauthn-client";
import "./passkey-offer.css";

/**
 * After a password sign-in, offers a passkey once per device: Face ID, Touch ID
 * or Windows Hello next time instead of the password.
 */
export function PasskeyOffer({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    let flagged = false;
    try { flagged = sessionStorage.getItem(PASSKEY_OFFER_FLAG) === "1"; sessionStorage.removeItem(PASSKEY_OFFER_FLAG); } catch {}
    if (!flagged) return;
    try { if (localStorage.getItem(passkeyOfferDismissedKey(userId))) return; } catch {}
    void (async () => {
      if (!(await platformPasskeyAvailable())) return;
      const status = await api<{ factors?: Array<{ kind: string; state: string }> }>("/api/auth/mfa/status").catch(() => null);
      if (!status || status.factors?.some((factor) => factor.kind === "webauthn" && factor.state === "active")) return;
      setOpen(true);
    })();
  }, [userId]);

  function dismiss() {
    try { localStorage.setItem(passkeyOfferDismissedKey(userId), new Date().toISOString()); } catch {}
    setOpen(false);
  }

  async function add() {
    setBusy(true); setError("");
    try {
      const result = await addPasskey();
      try { localStorage.setItem(passkeyOfferDismissedKey(userId), new Date().toISOString()); } catch {}
      if (result.recoveryCodes?.length) setCodes(result.recoveryCodes);
      else setOpen(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The passkey wasn't added.");
    } finally { setBusy(false); }
  }

  if (!open) return null;
  return <ClusterModal open onClose={codes ? () => setOpen(false) : dismiss} busy={busy} closeOnBackdrop={!codes} className="modal panel passkey-offer" ariaLabel={codes ? "Recovery codes" : "Add a passkey"}>
    {codes ? <>
      <LibraryIcon set="tabler" name="key" />
      <h2>Passkey added</h2>
      <p>Keep these codes somewhere safe. Each one signs you in once if you lose this device.</p>
      <div className="passkey-offer__codes">{codes.map((code) => <code key={code}>{code}</code>)}</div>
      <div className="passkey-offer__actions">
        <ClusterButton type="button" variant="secondary" onClick={() => void copyClusterText(codes.join("\n"))}>Copy codes</ClusterButton>
        <ClusterButton type="button" variant="primary" onClick={() => setOpen(false)}>Done</ClusterButton>
      </div>
    </> : <>
      <LibraryIcon set="tabler" name="fingerprint" />
      <h2>Sign in with a passkey</h2>
      <p>Use Face ID, Touch ID or Windows Hello next time instead of your password.</p>
      {error ? <p className="passkey-offer__error" role="alert">{error}</p> : null}
      <div className="passkey-offer__actions">
        <ClusterButton type="button" variant="secondary" disabled={busy} onClick={dismiss}>Not now</ClusterButton>
        <ClusterButton type="button" variant="primary" busy={busy} onClick={() => void add()}>Add passkey</ClusterButton>
      </div>
    </>}
  </ClusterModal>;
}
