import { useEffect, useState } from "react";
import { queryApi } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { RequestErrorState } from "../../components/RequestState";
import { InlineLoadingState } from "../../components/LoadingState";
import type { SecurityDiagnostics, Settings } from "../application/application-models";
import "../application/admin-control-center.css";

/* The server's own status on the one Admin overview. This used to be the
   Server settings Overview page. Server settings now opens at its first
   editable section, and this read-only summary lives here instead. */

type ServerRuntimeSummaryProps = { onOpenSecurity?: () => void };

export function ServerRuntimeSummary({ onOpenSecurity }: ServerRuntimeSummaryProps) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [securityDiagnostics, setSecurityDiagnostics] = useState<SecurityDiagnostics | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);

  async function refresh(force = false) {
    setError(null);
    try {
      const [nextSettings, nextDiagnostics] = await Promise.all([
        queryApi<Settings>("/api/server-config", { force, staleMs: 15_000, maxAgeMs: 2 * 60_000, tags: ["server-config"] }),
        queryApi<SecurityDiagnostics>("/api/security/diagnostics", { force, staleMs: 8_000, maxAgeMs: 2 * 60_000, tags: ["security-diagnostics", "operations"] }),
      ]);
      setSettings(nextSettings);
      setSecurityDiagnostics(nextDiagnostics);
    } catch (reason) {
      setError(reason);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void refresh(); }, []);

  if (loading) return <InlineLoadingState label="Loading server status" lines={3} />;
  if (error || !settings) return <RequestErrorState compact error={error} title="Server status is unavailable" onRetry={() => void refresh(true)} />;
  return (
    <div className="server-config-overview-grid-v238">
      <section className="panel server-config-runtime-v238">
        <div className="server-config-group-head-v238">
          <h2>Effective runtime</h2>
          <span>Read only</span>
        </div>
        <dl>
          <div>
            <dt>Data root</dt>
            <dd>
              <code>{settings.dataRoot || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>Upload root</dt>
            <dd>
              <code>{settings.uploadRoot || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>Database URL</dt>
            <dd>
              <code>{settings.databaseUrl || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>Config file</dt>
            <dd>
              <code>{settings.configPath || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>Public API</dt>
            <dd>
              <code>{settings.publicApiUrl || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>Public web</dt>
            <dd>
              <code>{settings.publicWebUrl || "—"}</code>
            </dd>
          </div>
        </dl>
      </section>

      <section className="panel server-config-health-v238">
        <div className="server-config-group-head-v238">
          <h2>Security state</h2>
          <span>{securityDiagnostics?.ok ? "Pass" : "Review"}</span>
        </div>
        <div className="server-config-health-grid-v238">
          <div>
            <span>Authentication</span>
            <strong>{securityDiagnostics?.authRequired ? "Required" : "Open"}</strong>
          </div>
          <div>
            <span>Discord gate</span>
            <strong>{securityDiagnostics?.discordLinkRequired ? "Required" : "Optional"}</strong>
          </div>
          <div>
            <span>Secure cookies</span>
            <strong>{securityDiagnostics?.secureCookies ? "On" : "Off"}</strong>
          </div>
          <div>
            <span>Rate limit</span>
            <strong>{securityDiagnostics?.rateLimitEnabled ? "On" : "Off"}</strong>
          </div>
          <div>
            <span>Origin checks</span>
            <strong>{securityDiagnostics?.mutationOriginRequired ? "On" : "Off"}</strong>
          </div>
          <div>
            <span>Security headers</span>
            <strong>{securityDiagnostics?.securityHeadersEnabled ? "On" : "Off"}</strong>
          </div>
          <div>
            <span>Encrypted secrets</span>
            <strong>{securityDiagnostics?.secretsEncryptedAtRest ? "On" : "Off"}</strong>
          </div>
          <div>
            <span>Audit rows</span>
            <strong>{securityDiagnostics?.auditRows ?? "—"}</strong>
          </div>
          <div>
            <span>Live clients</span>
            <strong>{securityDiagnostics?.collaboration?.streamConnections ?? "—"}</strong>
          </div>
        </div>
      </section>

      <section className="panel server-config-notes-v238">
        <div className="server-config-group-head-v238">
          <h2>Action queue</h2>
          <span>{securityDiagnostics?.notes?.length || 0}</span>
        </div>
        {securityDiagnostics?.notes?.length ? (
          <ul>
            {securityDiagnostics.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : (
          <ClusterEmptyState compact kind="empty" title="No diagnostic warnings" description="Current server diagnostics are within expected operating limits." />
        )}
        <div className="button-row compact">
          <ClusterButton type="button" variant="secondary" onClick={() => onOpenSecurity?.()}>
            Review security
          </ClusterButton>
          <span className="muted">Retention is set in Studio settings, under Privacy &amp; data.</span>
        </div>
      </section>

      <section className="panel server-config-release-v238">
        <div className="server-config-group-head-v238">
          <h2>Release and collaboration</h2>
          <span>{securityDiagnostics?.qualityGate?.workflowConfigured ? "Configured" : "Check"}</span>
        </div>
        <dl>
          <div>
            <dt>Verification</dt>
            <dd>
              <code>{securityDiagnostics?.qualityGate?.verificationCommand || "npm run verify"}</code>
            </dd>
          </div>
          <div>
            <dt>Routes audited</dt>
            <dd>{securityDiagnostics?.qualityGate?.routeAudit?.routeCount ?? "—"}</dd>
          </div>
          <div>
            <dt>Audit findings</dt>
            <dd>{securityDiagnostics?.qualityGate?.routeAudit?.findings ?? "—"}</dd>
          </div>
          <div>
            <dt>Active rooms</dt>
            <dd>{securityDiagnostics?.collaboration?.activeRooms ?? "—"}</dd>
          </div>
          <div>
            <dt>Presence sessions</dt>
            <dd>{securityDiagnostics?.collaboration?.presenceSessions ?? "—"}</dd>
          </div>
          <div>
            <dt>Pending broadcasts</dt>
            <dd>{securityDiagnostics?.collaboration?.pendingBroadcasts ?? "—"}</dd>
          </div>
          <div>
            <dt>Failed stream writes</dt>
            <dd>{securityDiagnostics?.collaboration?.failedWriteCount ?? "—"}</dd>
          </div>
          <div>
            <dt>Retained actions</dt>
            <dd>{securityDiagnostics?.collaboration?.retainedActions ?? "—"}</dd>
          </div>
          <div>
            <dt>Transport</dt>
            <dd>{securityDiagnostics?.collaboration?.transport || "—"}</dd>
          </div>
        </dl>
      </section>
    </div>
  );
}
