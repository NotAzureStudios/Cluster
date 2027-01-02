import { useState } from "react";
import { CLUSTER_NOTIFICATION_GROUPS, CLUSTER_NOTIFICATION_GROUP_LABELS, clusterDailyReport, notificationGroupDelivery, notificationLayout, type ClusterDailyReport, type NotificationGroup, type NotificationGroupDelivery, type NotificationLayout } from "@cluster/shared";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSettingsRow, ClusterSettingsSection } from "../../components/ClusterSettingsPrimitives";
import { ClusterSlider } from "../../components/ClusterSlider";
import { ClusterToggle } from "../../components/ClusterToggle";
import { previewClusterNotificationSound, previewClusterUiSound } from "../../core/cluster-sounds";
import { requestDesktopNotificationPermission } from "../../core/desktop";
import type { Settings } from "../application/application-models";
import "./notification-settings.css";

const GROUP_ICON: Record<NotificationGroup, ClusterIconName> = { needs: "user", messages: "comment", following: "star", studio: "home", system: "settings" };
const CHANNELS: Array<{ key: keyof NotificationGroupDelivery; label: string; icon: ClusterIconName }> = [{ key: "show", label: "Show", icon: "list" }, { key: "popup", label: "Pop up", icon: "bell" }, { key: "phone", label: "Phone", icon: "phone" }];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;

function Picture<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void }) {
  return <div className="ns-pictures" role="radiogroup" aria-label={label}>
    {options.map((option) => <ClusterButton unstyled type="button" key={option.value} role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}>
      <span data-picture={option.value} aria-hidden="true"><i /><i /><i /></span>{option.label}
    </ClusterButton>)}
  </div>;
}

/** Everything about notifications, on one page: what comes, how it looks, and when it stays quiet. */
export function NotificationSettings({ settings, patch, timeZone, desktop }: { settings: Settings; patch: <K extends keyof Settings>(key: K, value: Settings[K]) => void; timeZone?: string | null; desktop: boolean }) {
  const layout = notificationLayout(settings);
  const setLayout = (next: Partial<NotificationLayout>) => patch("notificationLayout", { ...layout, ...next });
  const report = clusterDailyReport(settings);
  // The time is a time where this person is, so the zone goes along with it.
  const setReport = (next: Partial<ClusterDailyReport>) => patch("userDailyReport", { ...report, timeZone: timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", ...next });
  const [permission, setPermission] = useState(() => typeof Notification === "undefined" ? "denied" : Notification.permission);
  function toggle(group: NotificationGroup, channel: keyof NotificationGroupDelivery, on: boolean) {
    patch("notificationGroups", { ...settings.notificationGroups, [group]: { ...notificationGroupDelivery(settings, group), [channel]: on } });
  }
  return <div className="ns">
    <ClusterSettingsSection title="What you hear about" id="account-notification-delivery-v11">
      <div className="ns-grid" role="table" aria-label="What you hear about">
        <div role="row"><span role="columnheader" />{CHANNELS.map((channel) => <span role="columnheader" key={channel.key}><ClusterIcon name={channel.icon} />{channel.label}</span>)}</div>
        {CLUSTER_NOTIFICATION_GROUPS.map((group) => {
          const delivery = notificationGroupDelivery(settings, group), words = CLUSTER_NOTIFICATION_GROUP_LABELS[group];
          return <div role="row" key={group}>
            <span role="rowheader"><i><ClusterIcon name={GROUP_ICON[group]} /></i><span><strong>{words.label}</strong><small>{words.detail}</small></span></span>
            {CHANNELS.map((channel) => <span role="cell" key={channel.key}>
              <ClusterToggle checked={delivery[channel.key]} disabled={channel.key === "show" ? group === "needs" : !delivery.show} onCheckedChange={(on) => toggle(group, channel.key, on)} aria-label={`${words.label}: ${channel.label}`} />
            </span>)}
          </div>;
        })}
      </div>
    </ClusterSettingsSection>

    <ClusterSettingsSection title="Layout" id="account-notification-layout">
      <div className="ns-look">
        <Picture label="Size" value={layout.style} options={[{ value: "cards", label: "Cards" }, { value: "compact", label: "Compact" }]} onChange={(style) => setLayout({ style })} />
        <Picture label="Bell opens" value={layout.panel} options={[{ value: "popover", label: "Drop-down" }, { value: "side", label: "Side panel" }]} onChange={(panel) => setLayout({ panel })} />
        <div className="ns-corner"><div className="ct-corner" role="radiogroup" aria-label="Where pop-ups appear">
          {CORNERS.map((corner) => { const current = (settings.userToastPosition || "top-right") === corner; return <button key={corner} type="button" role="radio" aria-checked={current} data-corner={corner} className={current ? "is-active" : ""} title={`Pop-ups: ${corner.replace("-", " ")}`} aria-label={corner.replace("-", " ")} onClick={() => patch("userToastPosition", corner)}><i aria-hidden="true" /></button>; })}
        </div><span>Pop-ups</span></div>
      </div>
      <ClusterSettingsRow label="Order"><ClusterSegmentedControl label="Order" value={layout.order} onChange={(order) => setLayout({ order })} options={[{ value: "needs", label: "Needs you first" }, { value: "time", label: "Newest" }, { value: "project", label: "By project" }]} /></ClusterSettingsRow>
      <ClusterSettingsRow label="Show what people wrote"><ClusterToggle checked={layout.quotes} onCheckedChange={(quotes) => setLayout({ quotes })} aria-label="Show what people wrote" /></ClusterSettingsRow>
    </ClusterSettingsSection>

    <ClusterSettingsSection title="Quiet hours and summary" id="account-quiet-hours-v11">
      <ClusterSettingsRow label="Quiet hours" description={settings.userQuietHoursEnabled ? timeZone || "UTC" : undefined}><ClusterToggle checked={settings.userQuietHoursEnabled ?? false} onCheckedChange={(on) => patch("userQuietHoursEnabled", on)} aria-label="Quiet hours" /></ClusterSettingsRow>
      {settings.userQuietHoursEnabled ? <>
        <ClusterSettingsRow label="From and to"><span className="ns-times"><ClusterInput type="time" aria-label="From" value={settings.userQuietHoursStart || "18:00"} onChange={(event) => patch("userQuietHoursStart", event.target.value)} /><ClusterInput type="time" aria-label="To" value={settings.userQuietHoursEnd || "09:00"} onChange={(event) => patch("userQuietHoursEnd", event.target.value)} /></span></ClusterSettingsRow>
        <ClusterSettingsRow label="Let through"><ClusterNativeSelect aria-label="Let through" value={settings.notificationQuietHoursBehavior || "critical-only"} onChange={(event) => patch("notificationQuietHoursBehavior", event.target.value as Settings["notificationQuietHoursBehavior"])}><option value="critical-only">Critical only</option><option value="silent">Nothing but security</option><option value="normal">Everything</option></ClusterNativeSelect></ClusterSettingsRow>
      </> : null}
      <ClusterSettingsRow label="Summary"><span className="ns-times">
        <ClusterNativeSelect aria-label="Summary" value={settings.userDigestCadence || "daily"} onChange={(event) => patch("userDigestCadence", event.target.value as Settings["userDigestCadence"])}><option value="off">Off</option><option value="daily">Daily</option><option value="weekly">Weekly</option></ClusterNativeSelect>
        {settings.userDigestCadence === "weekly" ? <ClusterNativeSelect aria-label="Summary day" value={settings.userDigestWeekday || 1} onChange={(event) => patch("userDigestWeekday", Number(event.target.value))}>{DAYS.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}</ClusterNativeSelect> : null}
        {settings.userDigestCadence !== "off" ? <ClusterInput type="time" aria-label="Summary time" value={settings.userDigestTime || "09:00"} onChange={(event) => patch("userDigestTime", event.target.value)} /> : null}
      </span></ClusterSettingsRow>
      <ClusterSettingsRow label="Daily report" description="Channel views, comments to answer, and what's due"><span className="ns-times">
        {report.on ? <><ClusterNativeSelect aria-label="In the report" value={report.parts.length === 1 ? report.parts[0] : "both"} onChange={(event) => setReport({ parts: event.target.value === "both" ? ["channels", "work"] : [event.target.value as "channels" | "work"] })}><option value="both">Channels and work</option><option value="channels">Channels</option><option value="work">Work</option></ClusterNativeSelect>
          <ClusterInput type="time" aria-label="Report time" value={report.time} onChange={(event) => { if (event.target.value) setReport({ time: event.target.value }); }} /></> : null}
        <ClusterToggle checked={report.on} onCheckedChange={(on) => setReport({ on })} aria-label="Daily report" />
      </span></ClusterSettingsRow>
    </ClusterSettingsSection>

    <ClusterSettingsSection title="Sounds and devices">
      <ClusterSettingsRow label="Notification sounds"><span className="ns-sound"><ClusterSlider min="0" max="100" step="1" value={settings.userNotificationSoundVolume ?? 70} disabled={settings.userNotificationSoundsEnabled === false} aria-label="Notification volume" onChange={(event) => patch("userNotificationSoundVolume", Number(event.target.value))} onPointerUp={(event) => previewClusterNotificationSound(Number(event.currentTarget.value))} /><ClusterToggle checked={settings.userNotificationSoundsEnabled !== false} onCheckedChange={(on) => patch("userNotificationSoundsEnabled", on)} aria-label="Notification sounds" /></span></ClusterSettingsRow>
      <ClusterSettingsRow label="Interface sounds"><span className="ns-sound"><ClusterSlider min="0" max="100" step="1" value={settings.userUiSoundVolume ?? 50} disabled={settings.userUiSoundsEnabled === false} aria-label="Interface volume" onChange={(event) => patch("userUiSoundVolume", Number(event.target.value))} onPointerUp={(event) => previewClusterUiSound(Number(event.currentTarget.value))} /><ClusterToggle checked={settings.userUiSoundsEnabled !== false} onCheckedChange={(on) => patch("userUiSoundsEnabled", on)} aria-label="Interface sounds" /></span></ClusterSettingsRow>
      {desktop ? null : <ClusterSettingsRow label="This browser" description={permission === "denied" ? "Blocked. Allow notifications for Cluster in the browser's site settings." : "Pop-ups while Cluster is behind other windows"}>
        {permission === "granted" ? <span className="ns-on"><ClusterIcon name="check" />On</span> : permission === "default" ? <ClusterButton size="compact" variant="secondary" onClick={() => void requestDesktopNotificationPermission().then((granted) => setPermission(granted ? "granted" : Notification.permission))}>Turn on</ClusterButton> : null}
      </ClusterSettingsRow>}
      <ClusterSettingsRow label="Discord"><ClusterNativeSelect aria-label="Discord" value={settings.notificationDiscordDelivery || "action-required"} onChange={(event) => patch("notificationDiscordDelivery", event.target.value as Settings["notificationDiscordDelivery"])}><option value="off">Off</option><option value="mentions">Mentions</option><option value="action-required">Mentions and what needs you</option><option value="all">Everything</option></ClusterNativeSelect></ClusterSettingsRow>
    </ClusterSettingsSection>
  </div>;
}
