import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { api } from "../../core/api";
import type { User } from "../application/application-models";
import type { NotificationProjectMode } from "@cluster/shared";

const MODES: Array<{ value: NotificationProjectMode; label: string; description: string }> = [
  { value: "all", label: "All", description: "Everything from this project, as set in Settings." },
  { value: "important", label: "Important only", description: "High and critical only. Anything that needs you still comes." },
  { value: "off", label: "Off", description: "Only what needs you." },
];

/* The one place to set how much a project notifies you. Settings keeps the
   switches for each kind; this keeps the project's level, next to the project. */
export function ProjectNotificationMenu({ projectId, currentUser, onUserUpdated }: {
  projectId: string;
  currentUser: User;
  onUserUpdated?: (user: User) => void;
}) {
  const saved = (currentUser.preferences as Record<string, any> | undefined)?.notificationProjectModes?.[projectId];
  const mode: NotificationProjectMode = saved === "important" || saved === "off" ? saved : "all";
  const current = MODES.find((item) => item.value === mode) || MODES[0];
  async function choose(next: NotificationProjectMode) {
    if (next === mode) return;
    const result = await api<{ ok: boolean; user: User }>("/api/me/preferences", {
      method: "PATCH",
      body: JSON.stringify({ preferences: { notificationProjectModes: { [projectId]: next } } }),
    });
    if (result?.user) onUserUpdated?.(result.user);
  }
  return <ClusterActionMenu
    iconOnly
    icon="bell"
    className={`pj-notify pj-notify--${mode}`}
    label={`Notifications: ${current.label}`}
    items={MODES.map((item) => ({
      id: `notify-${item.value}`,
      label: item.label,
      description: item.description,
      icon: item.value === mode ? "check" as const : undefined,
      onSelect: () => choose(item.value),
    }))}
  />;
}
