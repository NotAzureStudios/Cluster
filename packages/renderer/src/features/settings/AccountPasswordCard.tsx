import { useEffect, useId, useState, type FormEvent } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { api, queryApi } from "../../core/api";
import { compactDateTime } from "../../core/date-time";
import { showToast } from "../../core/toasts";
import type { User } from "../application/application-models";

type PasswordPolicy = { minimumLength: number; maximumLength: number };

/** Change your own password. The server checks the current password and
 * applies the same rules as an administrator setting one. */
export function AccountPasswordCard({ user, onUserUpdated }: { user: User; onUserUpdated: (user: User) => void }) {
  const currentId = useId();
  const nextId = useId();
  const confirmId = useId();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [policy, setPolicy] = useState<PasswordPolicy>({ minimumLength: 12, maximumLength: 1024 });

  useEffect(() => {
    void queryApi<{ passwordPolicy?: PasswordPolicy }>("/api/auth/config", { staleMs: 30_000 })
      .then((config) => { if (config.passwordPolicy) setPolicy(config.passwordPolicy); })
      .catch(() => undefined);
  }, []);

  function reset() {
    setOpen(false);
    setCurrent("");
    setNext("");
    setConfirm("");
    setVisible(false);
    setError("");
  }

  const tooShort = [...next].length > 0 && [...next].length < policy.minimumLength;
  const mismatch = confirm.length > 0 && confirm !== next;
  const ready = Boolean(current) && [...next].length >= policy.minimumLength && next === confirm && !busy;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<{ ok: boolean; user?: User }>("/api/auth/password", {
        method: "POST",
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      if (result.user) onUserUpdated(result.user);
      reset();
      showToast({ tone: "success", title: "Password changed", message: "Other devices were signed out." });
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : "Password could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  if (!user.passwordConfigured) return null;
  const changed = user.passwordChangedAt ? `Changed ${compactDateTime(user.passwordChangedAt)}` : "";

  return (
    <div className="settings-card-v092 span-2 account-password-v11">
      <div className="settings-card-head-v092">
        <h3>Password</h3>
        <span>{changed}</span>
        {!open ? <ClusterButton type="button" variant="secondary" size="compact" onClick={() => setOpen(true)}>Change</ClusterButton> : null}
      </div>
      {open ? (
        <form className="account-password-form-v11" onSubmit={(event) => void submit(event)}>
          <input type="text" autoComplete="username" value={user.username} readOnly hidden />
          <div className="field">
            <label htmlFor={currentId}>Current</label>
            <ClusterInput id={currentId} type={visible ? "text" : "password"} autoComplete="current-password" maxLength={policy.maximumLength} value={current} onChange={(event) => setCurrent(event.target.value)} required autoFocus />
          </div>
          <div className="field">
            <label htmlFor={nextId}>New</label>
            <ClusterInput id={nextId} type={visible ? "text" : "password"} autoComplete="new-password" minLength={policy.minimumLength} maxLength={policy.maximumLength} value={next} invalid={tooShort} onChange={(event) => setNext(event.target.value)} required />
            <small className="muted">{`At least ${policy.minimumLength} characters`}</small>
          </div>
          <div className="field">
            <label htmlFor={confirmId}>Confirm</label>
            <ClusterInput id={confirmId} type={visible ? "text" : "password"} autoComplete="new-password" maxLength={policy.maximumLength} value={confirm} invalid={mismatch} onChange={(event) => setConfirm(event.target.value)} required />
            {mismatch ? <small className="field-error-v199" role="alert">Doesn't match</small> : null}
          </div>
          {error ? <div className="error-box" role="alert">{error}</div> : null}
          <div className="button-row compact">
            <ClusterButton type="submit" variant="primary" size="compact" disabled={!ready}>{busy ? "Changing…" : "Change password"}</ClusterButton>
            <ClusterButton type="button" variant="quiet" size="compact" onClick={() => setVisible((value) => !value)}>{visible ? "Hide" : "Show"}</ClusterButton>
            <ClusterButton type="button" variant="quiet" size="compact" onClick={reset} disabled={busy}>Cancel</ClusterButton>
          </div>
        </form>
      ) : null}
    </div>
  );
}
