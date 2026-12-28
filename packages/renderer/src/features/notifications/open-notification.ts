import type { NotificationItem } from "@cluster/shared";
import { showToast } from "../../core/toasts";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { notificationWorkNavigation } from "./notification-navigation";

/** Whether a click leads somewhere. An announcement is read where it is. */
export function notificationCanOpen(item: NotificationItem) {
  if (item.entityType === "announcement" || item.resource?.kind === "announcement") return false;
  return item.entityType === "password_reset_request" || Boolean(notificationWorkNavigation(item));
}

/** Opens what a notification is about; false when that's the list itself. */
export function openNotification(item: NotificationItem, { onOpenUserAdmin }: { onOpenUserAdmin: () => void }) {
  if (item.entityType === "password_reset_request") { onOpenUserAdmin(); return true; }
  const target = notificationWorkNavigation(item);
  if (!target || target.screen === "inbox") return false;
  if (!openClusterWorkNavigation(target)) showToast({ tone: "warning", title: "That isn't available any more", duration: 4_000 });
  return true;
}
