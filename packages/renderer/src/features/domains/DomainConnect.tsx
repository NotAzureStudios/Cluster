import { useEffect, useState } from "react";
import { api, formatApiError } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";

export type DomainRecord = {
  id: string; domain: string; revision: number; verificationState: string;
  bindingHostname: string | null; bindingServerLabel: string | null;
  bindingDnsType?: "A" | "AAAA" | "CNAME" | null; bindingDnsTarget?: string | null;
};
type Mode = "lan" | "private_vpn" | "reverse_proxy" | "direct_https" | "managed_tunnel";
type Provider = "manual" | "tailscale" | "wireguard" | "caddy" | "nginx" | "cloudflare" | "custom";
type Profile = { mode: Mode; provider: Provider; webPort: number; apiPort: number; publicPort: number };
type Plan = { canonicalUrl: string; origin: { web: string; api: string }; instructions: string[]; artifacts: { filename: string; contents: string; purpose: string }[] };
type Check = { label: string; value: string; tone?: "good" | "bad" };

const MODES: Array<{ value: Mode; label: string; providers: Provider[] }> = [
  { value: "managed_tunnel", label: "Secure tunnel", providers: ["cloudflare", "custom"] },
  { value: "reverse_proxy", label: "Reverse proxy", providers: ["caddy", "nginx", "custom"] },
  { value: "direct_https", label: "Direct HTTPS", providers: ["manual", "caddy", "nginx"] },
  { value: "private_vpn", label: "Private VPN", providers: ["tailscale", "wireguard", "custom"] },
  { value: "lan", label: "Local network", providers: ["manual", "caddy", "nginx"] },
];
const PROVIDER_LABEL: Record<Provider, string> = { manual: "Built in", tailscale: "Tailscale", wireguard: "WireGuard", caddy: "Caddy", nginx: "nginx", cloudflare: "Cloudflare", custom: "Other" };
const TARGET_HINT = { CNAME: "tunnel-id.cfargotunnel.com", A: "203.0.113.10", AAAA: "2001:db8::10" } as const;

/** Accept a pasted https origin, but keep anything with a path or port visible for correction. */
export function bindingHostnameFromDraft(value: string): string {
  const raw = value.trim();
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      if (!url.username && !url.password && !url.port && url.pathname === "/" && !url.search && !url.hash) return url.hostname.toLowerCase().replace(/\.$/, "");
    } catch { /* leave as typed */ }
  }
  return raw.toLowerCase().replace(/\.$/, "");
}

const tone = (value: string): Check["tone"] => /^(ok|present|matching|reachable|valid|pass|listening|up)/i.test(value) ? "good" : /^(missing|mismatch|fail|error|invalid|unreachable|down|expired)/i.test(value) ? "bad" : undefined;

/** Point a verified domain at this server: the DNS record, then how members reach it. */
export function DomainConnect({ domain, onChanged }: { domain: DomainRecord; onChanged: () => Promise<void> }) {
  const verified = domain.verificationState === "verified";
  const [hostname, setHostname] = useState(domain.bindingHostname || `cluster.${domain.domain}`);
  const [dnsType, setDnsType] = useState<"CNAME" | "A" | "AAAA">(domain.bindingDnsType || "CNAME");
  const [target, setTarget] = useState(domain.bindingDnsTarget || "");
  const [profile, setProfile] = useState<Profile>({ mode: "managed_tunnel", provider: "cloudflare", webPort: 3000, apiPort: 4000, publicPort: 443 });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [bound, setBound] = useState(false);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/api/admin/domains/${encodeURIComponent(domain.id)}`;

  useEffect(() => {
    if (!verified) return;
    let active = true;
    void api<{ profile: Profile | null; plan: Plan | null; boundToThisServer: boolean }>(`${base}/connection`).then((result) => {
      if (!active) return;
      if (result.profile) setProfile(result.profile);
      setPlan(result.plan); setBound(result.boundToThisServer);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [base, verified, domain.revision]);

  async function run(done: string, action: () => Promise<unknown>) {
    setBusy(true); setStatus("");
    try { await action(); setStatus(done); } catch (reason) { setStatus(formatApiError(reason)); } finally { setBusy(false); }
  }

  if (!verified) return <p className="dm__hint">Verify ownership first.</p>;
  const host = bindingHostnameFromDraft(hostname);
  const record = `${host} ${dnsType} ${target || "…"}`;
  const mode = MODES.find((item) => item.value === profile.mode) || MODES[0];

  return <>
    {status ? <p className="dm__status" role="status">{status}</p> : null}

    <h4>Address</h4>
    <div className="dm__group">
      <label className="dm__row"><span>Hostname</span><ClusterTextInput value={hostname} onChange={(event) => setHostname(event.target.value)} onBlur={() => setHostname(host)} placeholder={`cluster.${domain.domain}`} /></label>
      <div className="dm__row"><span>Record</span><ClusterSegmentedControl value={dnsType} onChange={(value) => { setDnsType(value as typeof dnsType); setTarget(""); }} label="DNS record type" size="compact" options={[{ value: "CNAME", label: "CNAME" }, { value: "A", label: "A" }, { value: "AAAA", label: "AAAA" }]} /></div>
      <label className="dm__row"><span>Points to</span><ClusterTextInput value={target} onChange={(event) => setTarget(event.target.value)} placeholder={TARGET_HINT[dnsType]} /></label>
      <div className="dm__record"><span>DNS</span><code>{record}</code><ClusterIconButton size="compact" label="Copy record" disabled={!target} onClick={() => copyClusterText(record)}><ClusterIcon name="file" /></ClusterIconButton></div>
      <div className="dm__actions">
        {domain.bindingHostname ? <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void run("Address removed. Clean up DNS at your provider.", async () => { await api(`${base}/unbind`, { method: "POST", body: JSON.stringify({ expectedRevision: domain.revision }) }); await onChanged(); })}>Remove</ClusterButton> : null}
        {domain.bindingHostname ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void run("DNS checked.", async () => {
          const dns = await api<{ ownership: string; routing: string }>(`${base}/dns-status`);
          setChecks([{ label: "Ownership record", value: dns.ownership, tone: tone(dns.ownership) }, { label: "Address record", value: dns.routing.replace("_", " "), tone: tone(dns.routing) }]);
        })}>Check DNS</ClusterButton> : null}
        <ClusterButton size="compact" variant="primary" disabled={busy || !host || !target.trim() || /[/?#:]/.test(host)} onClick={() => void run("Address saved. Add the DNS record at your provider.", async () => {
          await api(`${base}/bind`, { method: "POST", body: JSON.stringify({ expectedRevision: domain.revision, hostname: host, dnsType, dnsTarget: target.trim() }) });
          await onChanged();
        })}>{domain.bindingHostname ? "Update" : "Save"}</ClusterButton>
      </div>
    </div>

    <h4>Access</h4>
    <div className="dm__group">
      <div className="dm__row"><span>Through</span><ClusterSelect ariaLabel="Connection mode" value={profile.mode} disabled={!bound} onChange={(value) => { const next = MODES.find((item) => item.value === value)!; setProfile((current) => ({ ...current, mode: next.value, provider: next.providers[0], publicPort: next.value === "lan" ? 80 : 443 })); }} options={MODES.map((item) => ({ value: item.value, label: item.label }))} /></div>
      <div className="dm__row"><span>Using</span><ClusterSelect ariaLabel="Gateway" value={profile.provider} disabled={!bound} onChange={(value) => setProfile((current) => ({ ...current, provider: value as Provider }))} options={mode.providers.map((provider) => ({ value: provider, label: PROVIDER_LABEL[provider] }))} /></div>
      <details className="dm__more"><summary>Ports</summary>
        <label className="dm__row"><span>Web</span><input className="dm__date" type="number" min={1} max={65535} value={profile.webPort} onChange={(event) => setProfile((current) => ({ ...current, webPort: Number(event.target.value) }))} /></label>
        <label className="dm__row"><span>API</span><input className="dm__date" type="number" min={1} max={65535} value={profile.apiPort} onChange={(event) => setProfile((current) => ({ ...current, apiPort: Number(event.target.value) }))} /></label>
      </details>
      {!bound ? <p className="dm__hint">Save an address first.</p> : null}
      <div className="dm__actions">
        <ClusterButton size="compact" variant="primary" disabled={busy || !bound} onClick={() => void run("Access plan saved. Follow the steps below.", async () => {
          const result = await api<{ profile: Profile; plan: Plan }>(`${base}/connection`, { method: "PUT", body: JSON.stringify({ expectedRevision: domain.revision, ...profile }) });
          setProfile(result.profile); setPlan(result.plan); setChecks(null); await onChanged();
        })}>{plan ? "Update plan" : "Make plan"}</ClusterButton>
      </div>
    </div>

    {plan ? <>
      <h4>Setup</h4>
      <div className="dm__group">
        <div className="dm__record"><span>URL</span><code>{plan.canonicalUrl}</code><ClusterIconButton size="compact" label="Copy URL" onClick={() => copyClusterText(plan.canonicalUrl)}><ClusterIcon name="file" /></ClusterIconButton></div>
        <div className="dm__record"><span>Upstream</span><code>{plan.origin.web}</code><ClusterIconButton size="compact" label="Copy upstream" onClick={() => copyClusterText(plan.origin.web)}><ClusterIcon name="file" /></ClusterIconButton></div>
        <ol className="dm__steps">{plan.instructions.map((step, index) => <li key={index}>{step}</li>)}</ol>
        {plan.artifacts.map((artifact) => <details key={artifact.filename} className="dm__more">
          <summary>{artifact.filename}</summary>
          <pre className="dm__file">{artifact.contents}</pre>
          <div className="dm__actions"><ClusterButton size="compact" variant="secondary" onClick={() => copyClusterText(artifact.contents)}>Copy</ClusterButton></div>
        </details>)}
        <div className="dm__actions">
          <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void run("Bundle downloaded.", async () => {
            const result = await api<{ bundle: object }>(`${base}/deployment/bundle`);
            const url = URL.createObjectURL(new Blob([JSON.stringify(result.bundle, null, 2)], { type: "application/json" }));
            const anchor = document.createElement("a"); anchor.href = url; anchor.download = `cluster-${domain.domain}.json`; anchor.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          })}><ClusterIcon name="download" aria-hidden="true" /> Bundle</ClusterButton>
          <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void run("Checked.", async () => {
            const [ready, local, outside] = await Promise.all([
              api<{ configured: boolean; checks: Array<{ label: string; pass: boolean }> }>(`${base}/deployment/readiness`),
              api<{ local: { web: string; api: string } }>(`${base}/connection/check`),
              profile.mode === "lan" || profile.mode === "private_vpn" ? Promise.resolve(null) : api<{ dns: string; tls: string; http: string }>(`${base}/connection/check-public`),
            ]);
            setChecks([
              { label: "Server settings", value: ready.configured ? "Match" : `${ready.checks.filter((item) => !item.pass).length} to change`, tone: ready.configured ? "good" : "bad" },
              { label: "Web", value: local.local.web, tone: tone(local.local.web) },
              { label: "API", value: local.local.api, tone: tone(local.local.api) },
              ...(outside ? [{ label: "Public DNS", value: outside.dns, tone: tone(outside.dns) }, { label: "Certificate", value: outside.tls, tone: tone(outside.tls) }, { label: "HTTPS", value: outside.http, tone: tone(outside.http) }] : []),
            ]);
          })}>Test connection</ClusterButton>
        </div>
      </div>
    </> : null}

    {checks ? <div className="dm__group dm__checks">{checks.map((check) => <div key={check.label} className="dm__row"><span>{check.label}</span><b data-tone={check.tone}>{check.value.replace(/_/g, " ")}</b></div>)}</div> : null}
  </>;
}
