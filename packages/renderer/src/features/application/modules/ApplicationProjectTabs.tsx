import { useLiveCount } from "../../../core/live-events";
import type { ReactNode } from "react";
import { usePresenceUpdates } from "../../../core/presence-store";
import { emitLive } from "../../../core/live-events";
import { nativeShell, switchServer } from "../../mobile/native-shell";
import { isClosedTicketStage } from "@cluster/shared";
import { ClusterNativeSelect } from "../../../components/ClusterNativeControls";
import { ClusterTextInput } from "../../../components/ClusterTextInput";
import { useEffect, useRef, useState } from "react";
import { API_URL, api, queryApi } from "../../../core/api";
import { useVisibleRefresh } from "../../../core/visible-refresh";
import { reconnectBackoffDelay } from "../../../core/reconnect-backoff";
import { copyClusterText } from "../../../core/clipboard";
import { setAuthoritativeDesktopBadge } from "../../../core/desktop-badge";
import { desktopWorkspaceRouteFromCurrentLocation, openCurrentWorkInDesktopWindow } from "../../workflow/workspace-window";
import { createNavigationState, navigationHash, type AppScreen } from "../../../core/navigation";
import { canUseTool } from "../../../core/permissions";
import { compactDateTime } from "../../../core/date-time";
import { formatRelativeTime, levelLabel } from "../../../core/format";
import { ClusterIcon, type ClusterIconName } from "../../../components/ClusterIcon";
import { collectBoardCards, projectMemberIds, projectStatusLabel } from "../../projects/projects-utils";
import { appearsOffline, displayUserName, presenceLabel, presenceState, userInitial } from "../../people/people-utils";
import { PresenceAvatar } from "../../../components/PresenceAvatar";
import { useDesktopNotificationSync } from "../../notifications/desktop-notification-sync";
import { playClusterNotificationSound } from "../../../core/cluster-sounds";
import { notificationCanOpen, openNotification } from "../../notifications/open-notification";
import { notificationPopup } from "../../notifications/notification-popup";
import { useNotificationBell } from "../../notifications/use-notification-bell";
import { NotificationPanel } from "../../notifications/NotificationPanel";
import { CLUSTER_LIVE_NOTIFICATION_EVENT, CLUSTER_NOTIFICATION_READ_STATE_EVENT } from "../../notifications/notification-events";
import { openClusterWorkNavigation } from "../../workflow/work-navigation";
import { notificationLayout, type NotificationItem } from "@cluster/shared";
import { openTicketWorkspace } from "../../tickets/ticket-navigation";

import { ClusterSelect } from "../../../components/ClusterSelect";
import { ClusterButton, ClusterIconButton } from "../../../components/ClusterButton";
import { ClusterActionMenu } from "../../../components/ClusterContextActions";
import type { User, Project, Priority, Board, Settings, NotificationSeverity, TicketCard } from "../application-models";import { PRIORITY_CREATE_OPTIONS } from "./priority-options";
import { shouldHandleGlobalNavigationShortcut } from "../../../core/accessibility";
import type { SmartWorkspaceContext } from "../../../core/smart-interface";
import { MobilePrimaryNavigation } from "./MobilePrimaryNavigation";
import { MobileViewportRuntime } from "./MobileViewportRuntime";
import { ClusterTextArea } from "../../../components/ClusterTextArea";
import { ClusterFloatingSurface } from "../../../components/ClusterFloatingSurface";
import { ClusterTaskbar } from "../../shell/ShellPrimitives";
import { clearToasts, dismissToast, showToast } from "../../../core/toasts";
import { ClusterSegmentedControl } from "../../../components/ClusterSegmentedControl";
import { TaskbarHistory } from "../../shell/TaskbarHistory";
import { TaskbarTransferCenter } from "../../shell/TaskbarTransferCenter";
import { TaskbarProjectTabs } from "../../shell/TaskbarProjectTabs";
import { createClusterCreateIntentControl } from "../../create/create-intent-control";
import { createTaskbarActionRequestGate } from "./taskbar-action-requests";
import { CLUSTER_OPEN_CONTEXTUAL_HELP_EVENT } from "../../help/contextual-help";
import { createClusterCommandInvocation } from "../../search/cluster-command-invocation";
import { TaskbarPinChooser, TaskbarPinnedTools } from "../../shell/TaskbarPinnedTools";


const TASKBAR_PRESENCE_OPTIONS = [
  { value: "available", label: "Available", meta: "Open to messages" },
  { value: "busy", label: "Busy", meta: "Limited interruptions" },
  { value: "focus", label: "Focus", meta: "Heads-down work" },
  { value: "do_not_disturb", label: "Do not disturb", meta: "Silence interruptions" },
  { value: "away", label: "Away", meta: "Temporarily unavailable" },
] as const;

export function ProjectTabsBar({ projects, openProjectIds, pinnedProjectIds, activeProjectId, screen, currentRoute, user, settings, commandPaletteOpen, resumeContext, onResumeContext, onClearResumeContext, onOpenHome, onOpenProject, onCloseProject, onToggleProjectPin, onMoveProjectTab, onCloseOtherProjects, onOpenProjects, onOpenMyWork, onOpenNotifications, onOpenTickets, onOpenPeople, onOpenUserAdmin, onOpenProfile, onOpenSettings, onOpenNotificationSettings, onOpenQuickCreate, onOpenCommandPalette, onOpenNavigation, onPresenceChange, onLogout, pinnedTools, pinnableTools, onOpenPinnedTool, onTogglePinnedTool, projectTabsShown, onToggleProjectTabs }: { projects: Project[]; openProjectIds: string[]; pinnedProjectIds: string[]; activeProjectId?: string | null; screen: AppScreen; currentRoute?: string; user: User; settings: Settings; commandPaletteOpen: boolean; resumeContext?: SmartWorkspaceContext | null; onResumeContext?: () => void; onClearResumeContext?: () => void; onOpenHome: () => void; onOpenProject: (projectId: string) => void; onCloseProject: (projectId: string) => void; onToggleProjectPin: (projectId: string) => void; onMoveProjectTab: (projectId: string, delta: -1 | 1) => void; onCloseOtherProjects: (projectId: string) => void; onOpenProjects: () => void; onOpenMyWork: () => void; onOpenNotifications: () => void; onOpenTickets: () => void; onOpenPeople: () => void; onOpenUserAdmin: () => void; onOpenProfile: () => void; onOpenSettings: () => void; onOpenNotificationSettings: () => void; onOpenQuickCreate: () => void; onOpenCommandPalette: () => void; onOpenNavigation: () => void; onPresenceChange: (availability: string, message?: string | null, connectionVisibility?: "visible" | "invisible") => Promise<void>; onLogout: () => void; pinnedTools: AppScreen[]; pinnableTools: AppScreen[]; onOpenPinnedTool: (screen: AppScreen) => void; onTogglePinnedTool: (screen: AppScreen) => void | Promise<void>; projectTabsShown: boolean; onToggleProjectTabs: () => void | Promise<void> }) {
  // The account chip shows the signed-in person's own presence; follow the live answer.
  usePresenceUpdates();
  const assignedProjectCount = projects.filter((project) => projectMemberIds(project).includes(user.id)).length;
  const canSeeProjects = canUseTool(user, "projects");
  const canSeeMyWork = canUseTool(user, "mywork");
  const canSeeNotifications = canUseTool(user, "inbox");
  const canSeeTickets = settings.ticketsEnabled !== false && canUseTool(user, "tickets");
  const canSeePeople = canUseTool(user, "people");
  const canSeeSettings = canUseTool(user, "settings");
  const primaryStudioTeam = user.studioTeams?.find((team) => team.primaryMembership) || user.studioTeams?.[0] || null;
  const accountRoleLabel = user.isAdmin ? "Administrator" : user.title?.trim() || user.workspaceRole?.trim() || (user.accountType ? user.accountType.replace(/[_-]+/g, " ") : "Member");
  const accountContextLabel = [user.department?.trim(), primaryStudioTeam?.name?.trim()].filter(Boolean).join(" · ");
  const desktopShell = typeof window !== "undefined" && (new URLSearchParams(window.location.search).get("clusterDesktop") === "1" || /ClusterDesktop\//i.test(window.navigator.userAgent));
  const detachableWorkspaceRoute = desktopWorkspaceRouteFromCurrentLocation(currentRoute);
  useEffect(() => {
    const handleMouseHistory = (event: MouseEvent) => {
      if (event.button === 3) {
        event.preventDefault();
        window.history.back();
      } else if (event.button === 4) {
        event.preventDefault();
        window.history.forward();
      }
    };
    const handleKeyboardHistory = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !shouldHandleGlobalNavigationShortcut(event)) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        window.history.back();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        window.history.forward();
      }
    };
    if (desktopShell) window.addEventListener("mouseup", handleMouseHistory, true);
    window.addEventListener("keydown", handleKeyboardHistory, true);
    return () => {
      if (desktopShell) window.removeEventListener("mouseup", handleMouseHistory, true);
      window.removeEventListener("keydown", handleKeyboardHistory, true);
    };
  }, [desktopShell]);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const accountUtilityInvocationRef = useRef(createClusterCommandInvocation());
  const [accountUtilityBusy, setAccountUtilityBusy] = useState(false);
  const [accountUtilityError, setAccountUtilityError] = useState("");
  function invokeAccountUtility(action: () => void | boolean | Promise<void | boolean>, failure: string) {
    // Invoke synchronously from the activating user gesture (native clipboard
    // and window actions cannot be deferred to a microtask before invocation).
    const pending = accountUtilityInvocationRef.current.run(action);
    if (!pending) return;
    setAccountUtilityError("");
    setAccountUtilityBusy(true);
    void pending.then((confirmed) => {
      if (confirmed) setUserMenuOpen(false);
      else setAccountUtilityError(failure);
    }).finally(() => setAccountUtilityBusy(false));
  }
  const [notificationMenuOpen, setNotificationMenuOpen] = useState(false);
  // Windows and the browser show them too, so the connection stays up behind other windows.
  const systemNotifications = desktopShell || (typeof Notification !== "undefined" && Notification.permission === "granted");
  useDesktopNotificationSync({ enabled: canSeeNotifications && systemNotifications, userId: user.id, onOpen: (item) => followNotification(item) });
  const { count: notificationCount, severity: notificationSeverity } = useNotificationBell({ enabled: canSeeNotifications, background: systemNotifications, userId: user.id,
    onAnnounce: (item) => { if (item.popup && !item.read) notificationPopup(item, () => followNotification(item)); } });
  // The Windows badge is everything unread, not what's loaded or filtered here.
  useEffect(() => { void setAuthoritativeDesktopBadge(notificationCount); }, [notificationCount]);
  // Tickets nobody has picked up, plus yours waiting on a reply.
  const ticketsWaiting = useLiveCount("/api/studio/tickets/summary", ["tickets"], canSeeTickets);
  const [ticketMenuOpen, setTicketMenuOpen] = useState(false);
  const [ticketCreateOpen, setTicketCreateOpen] = useState(false);
  const [personalTickets, setPersonalTickets] = useState<TicketCard[]>([]);
  const [ticketLoading, setTicketLoading] = useState(false);
  const [ticketSaving, setTicketSaving] = useState(false);
  // One taskbar Quick Ticket submission per intent, before React can rerender.
  // Uncertain retries reuse the server receipt; only an explicit new form resets it.
  const ticketCreateIntentRef = useRef(createClusterCreateIntentControl());
  const ticketLoadSequenceRef = useRef(0);
  const [ticketStatus, setTicketStatus] = useState("");
  const [ticketDraft, setTicketDraft] = useState({
    title: "",
    description: "",
    priority: "medium" as Priority,
    projectId: "",
    boardId: "",
    listId: "",
  });
  const [ticketBoardOptions, setTicketBoardOptions] = useState<Board[]>([]);
  const [presenceBusy, setPresenceBusy] = useState(false);
  const [presenceError, setPresenceError] = useState("");
  const presenceRequestGateRef = useRef(createTaskbarActionRequestGate());
  const [presenceMessage, setPresenceMessage] = useState(user.statusMessage || "");
  const userMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const notificationMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const ticketMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    setPresenceMessage(user.statusMessage || "");
  }, [user.statusMessage]);
  async function updateOwnPresence(availability = user.status || "available", message: string | null = presenceMessage.trim() || null, connectionVisibility?: "visible" | "invisible") {
    const gate = presenceRequestGateRef.current;
    if (!gate.beginMutation()) return;
    setPresenceBusy(true);
    setPresenceError("");
    try {
      await onPresenceChange(availability, message, connectionVisibility);
    } catch (error) {
      setPresenceError(error instanceof Error ? error.message : "Could not save your presence. Try again.");
    } finally {
      gate.endMutation();
      setPresenceBusy(false);
    }
  }
  function ticketIsClosed(card: TicketCard) {
    return isClosedTicketStage(card.ticketStage);
  }
  async function loadPersonalTickets(force = false) {
    const requestId = ++ticketLoadSequenceRef.current;
    if (!canSeeTickets) {
      setPersonalTickets([]);
      setTicketLoading(false);
      return;
    }
    setTicketLoading(true);
    try {
      const workspace = await queryApi<{ boards: Board[] }>("/api/tickets/workspace", { staleMs: 15_000, maxAgeMs: 5 * 60_000, force, tags: ["tickets", "workspace"] });
      if (requestId === ticketLoadSequenceRef.current) setTicketBoardOptions(workspace.boards || []);
      const rows = collectBoardCards(workspace.boards || [])
        .filter((card) => card.assigneeId === user.id)
        .filter((card) => card.workItemKind === "ticket")
        .filter((card) => !ticketIsClosed(card))
        .sort((a, b) => {
          const weight = { urgent: 4, high: 3, medium: 2, low: 1 } as const;
          const priorityDelta = weight[b.priority] - weight[a.priority];
          if (priorityDelta) return priorityDelta;
          const aDue = a.dueDate ? new Date(a.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
          const bDue = b.dueDate ? new Date(b.dueDate).getTime() : Number.MAX_SAFE_INTEGER;
          return aDue - bDue || a.title.localeCompare(b.title);
        });
      if (requestId !== ticketLoadSequenceRef.current) return;
      setPersonalTickets(rows);
      // A successful submission notice should not vanish during list reconciliation.
      setTicketStatus((message) => message.startsWith("Ticket submitted") ? message : "");
    } catch (error) {
      if (requestId === ticketLoadSequenceRef.current) setTicketStatus((message) => message.startsWith("Ticket submitted")
        ? `${message.split(" Ticket list refresh failed;")[0]} Ticket list refresh failed; use Refresh again later.`
        : error instanceof Error ? error.message : "Your tickets could not be loaded.");
    } finally {
      if (requestId === ticketLoadSequenceRef.current) setTicketLoading(false);
    }
  }
  function openPersonalTickets(query = "") {
    setTicketMenuOpen(false);
    setTicketCreateOpen(false);
    openTicketWorkspace({ assigneeId: user.id, query });
  }
  async function submitPersonalTicket() {
    if (!ticketCreateIntentRef.current.begin()) {
      if (ticketCreateIntentRef.current.committed) setTicketStatus("This ticket was already submitted. Choose New ticket to start another.");
      return;
    }
    const title = ticketDraft.title.trim();
    if (!title) {
      setTicketStatus("Add a ticket title.");
      ticketCreateIntentRef.current.finish();
      return;
    }
    if (settings.ticketsRequireProject && !ticketDraft.projectId) {
      setTicketStatus("Select a project. Studio policy requires one for new tickets.");
      ticketCreateIntentRef.current.finish();
      return;
    }
    if (ticketDraft.projectId && !ticketDraft.listId) {
      setTicketStatus("Choose an active destination Board and List for this Project Ticket, or use Studio Tickets.");
      ticketCreateIntentRef.current.finish();
      return;
    }
    setTicketSaving(true);
    setTicketStatus("");
    try {
      const body = JSON.stringify({
        projectId: ticketDraft.projectId || null,
        boardId: ticketDraft.projectId ? ticketDraft.boardId || null : null,
        listId: ticketDraft.projectId ? ticketDraft.listId || null : null,
        title,
        description: ticketDraft.description.trim(),
        priority: ticketDraft.priority,
        labels: ["personal-submission"],
        assigneeId: user.id,
      });
      const headers = new Headers();
      headers.set("X-Cluster-Idempotency-Key", ticketCreateIntentRef.current.requestKey("POST", "/api/tickets", body));
      await api<TicketCard>("/api/tickets", { method: "POST", body, headers });
      // Commit immediately after the server acknowledges creation. Subsequent
      // list-refresh or notification failures must never recreate this ticket.
      ticketCreateIntentRef.current.commit();
      setTicketDraft({
        title: "",
        description: "",
        priority: "medium",
        projectId: "",
        boardId: "",
        listId: "",
      });
      setTicketCreateOpen(false);
      setTicketStatus("Ticket submitted and assigned to you.");
      await loadPersonalTickets();
      window.dispatchEvent(new Event("cluster-ticket-workspace-changed"));
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "IDEMPOTENCY_ALREADY_COMMITTED") {
        // A private receipt confirms the ticket was created without exposing its
        // old payload. Preserve the intent fence and refresh the authoritative list.
        ticketCreateIntentRef.current.commit();
        setTicketStatus("Ticket submitted previously. The server confirmed the existing submission; refreshing your tickets without submitting a duplicate.");
        void loadPersonalTickets(true).catch(() => undefined);
      } else {
        setTicketStatus(error instanceof Error ? error.message : "Ticket submission failed.");
      }
    } finally {
      ticketCreateIntentRef.current.finish();
      setTicketSaving(false);
    }
  }
  useEffect(() => {
    if (!canSeeTickets) { ++ticketLoadSequenceRef.current; return; }
    void loadPersonalTickets();
    const refresh = () => void loadPersonalTickets();
    window.addEventListener("cluster-ticket-workspace-changed", refresh);
    return () => { ++ticketLoadSequenceRef.current; window.removeEventListener("cluster-ticket-workspace-changed", refresh); };
  }, [canSeeTickets, user.id]);

  useVisibleRefresh(() => loadPersonalTickets(), { enabled: canSeeTickets, intervalMs: 60_000 });
  function followNotification(item: NotificationItem) {
    setNotificationMenuOpen(false);
    if (!openNotification(item, { onOpenUserAdmin })) onOpenNotifications();
  }
  const desktopActiveProject = activeProjectId ? projects.find((project) => project.id === activeProjectId) : undefined;
  useEffect(() => {
    if (!desktopShell) return;
    window.__clusterDesktopState = {
      schema: 2,
      unreadNotifications: Math.max(0, Math.min(100000, Math.floor(notificationCount))),
      activeScreen: String(screen),
      activeRoute: String(currentRoute || screen).slice(0, 420),
      activeInspector: new URL(window.location.href).searchParams.get("inspect")?.slice(0, 220) || undefined,
      serverLabel: String(settings.studioName || settings.appDisplayName || "Cluster").slice(0, 120),
      userLabel: String(user.displayName || user.username || "").slice(0, 120),
      presenceLabel: String(presenceLabel(user) || user.status || "").slice(0, 160),
      activeProjectId: desktopActiveProject?.id,
      activeProjectName: desktopActiveProject?.name?.slice(0, 120),
    };
    return () => {
      delete window.__clusterDesktopState;
    };
  }, [desktopShell, notificationCount, screen, currentRoute, settings.studioName, settings.appDisplayName, user.displayName, user.username, user.status, user.statusMessage, desktopActiveProject?.id, desktopActiveProject?.name]);
  useEffect(() => {
    if (!desktopShell) return;
    const syncInspector = () => {
      if (!window.__clusterDesktopState) return;
      window.__clusterDesktopState = {
        ...window.__clusterDesktopState,
        activeInspector: new URL(window.location.href).searchParams.get("inspect")?.slice(0, 220) || undefined,
      };
    };
    syncInspector();
    window.addEventListener("cluster:inspector-state-changed", syncInspector);
    window.addEventListener("popstate", syncInspector);
    return () => {
      window.removeEventListener("cluster:inspector-state-changed", syncInspector);
      window.removeEventListener("popstate", syncInspector);
    };
  }, [desktopShell]);
  const notificationBadgeLabel = `${notificationCount} unread ${notificationSeverity} notification${notificationCount === 1 ? "" : "s"}`;
  const appearingOffline = appearsOffline(user);
  const taskbarUserMenu = (
    <div className="cl-tb-menu">
      <ClusterButton ref={userMenuTriggerRef} unstyled type="button" className={`cl-tb-profile ${screen === "people" ? "active" : ""}`} onClick={() => { if (presenceRequestGateRef.current.isMutating() || accountUtilityInvocationRef.current.isExecuting()) return; setAccountUtilityError(""); setUserMenuOpen((open) => !open); setNotificationMenuOpen(false); setTicketMenuOpen(false); }} title="Open account menu" aria-haspopup="dialog" aria-expanded={userMenuOpen}>
        <PresenceAvatar userId={user.id} imageUrl={user.avatarUrl} accentColor={user.personalAccentColor} label={displayUserName(user)} fallback={userInitial(user)} state={presenceState(user)} title={presenceLabel(user)} className="cl-tb-profile__avatar" />
        <span className="cl-tb-profile__copy">
          <strong>{displayUserName(user)}</strong>
          <small>{presenceLabel(user)}</small>
        </span>
        <ClusterIcon name="chevron-down" className="cl-tb-profile__chevron" />
      </ClusterButton>
      <ClusterFloatingSurface
        open={userMenuOpen}
        anchorRef={userMenuTriggerRef}
        placement="bottom-end"
        mobileMode="sheet"
        className="taskbar-user-dropdown-v078 taskbar-user-dropdown-v228 taskbar-account-menu-v546 taskbar-floating-menu-v522"
        label="Account and presence"
        canDismiss={() => !presenceRequestGateRef.current.isMutating() && !accountUtilityInvocationRef.current.isExecuting()}
        onDismiss={() => { if (!presenceRequestGateRef.current.isMutating() && !accountUtilityInvocationRef.current.isExecuting()) setUserMenuOpen(false); }}
      >
        <header className="taskbar-account-header-v546">
          <ClusterButton unstyled type="button" className="taskbar-account-identity-v546" onClick={() => { setUserMenuOpen(false); onOpenProfile(); }}>
            <PresenceAvatar userId={user.id} imageUrl={user.avatarUrl} accentColor={user.personalAccentColor} label={displayUserName(user)} fallback={userInitial(user)} state={presenceState(user)} title={presenceLabel(user)} className="taskbar-menu-avatar-v228" />
            <span className="taskbar-account-copy-v546">
              <span className="taskbar-account-name-row-v546">
                <strong>{displayUserName(user)}</strong>
                {user.isAdmin && <small className="taskbar-account-admin-chip-v546">Admin</small>}
              </span>
              <span className="taskbar-account-username-v546">@{user.username}</span>
              <span className="taskbar-account-role-v546">{accountRoleLabel}{accountContextLabel ? ` · ${accountContextLabel}` : ""}</span>
            </span>
            <ClusterIcon name="chevron-right" className="taskbar-account-chevron-v546" />
          </ClusterButton>
          <div className="taskbar-account-facts-v546" aria-label="Account summary">
            <span><strong>{assignedProjectCount}</strong> project{assignedProjectCount === 1 ? "" : "s"}</span>
            {primaryStudioTeam?.name && <span>{primaryStudioTeam.name}</span>}
            <span>{appearingOffline ? "Appearing offline" : presenceLabel(user)}</span>
          </div>
        </header>

        <section className="taskbar-account-section-v546" aria-labelledby="taskbar-presence-heading">
          <div className="taskbar-account-section-heading-v546">
            <span id="taskbar-presence-heading">Presence</span>
            {presenceBusy && <small>Saving…</small>}
          </div>
          {presenceError ? <p role="alert" className="taskbar-presence-error-v548">{presenceError}</p> : null}
          <div className="taskbar-presence-presets-v546" role="group" aria-label="Presence status">
            {TASKBAR_PRESENCE_OPTIONS.map((option) => {
              const active = (user.status || "available") === option.value;
              return (
                <ClusterButton
                  key={option.value}
                  unstyled
                  type="button"
                  className={`taskbar-presence-option-v546 ${active ? "active" : ""}`}
                  data-status={option.value}
                  aria-pressed={active}
                  disabled={presenceBusy}
                  onClick={() => void updateOwnPresence(option.value)}
                >
                  <span className="taskbar-presence-dot-v546" aria-hidden="true" />
                  <span><strong>{option.label}</strong></span>
                </ClusterButton>
              );
            })}
          </div>
          <ClusterButton
            unstyled
            type="button"
            className={`taskbar-presence-visibility-v546 ${appearingOffline ? "active" : ""}`}
            aria-pressed={appearingOffline}
            disabled={presenceBusy}
            onClick={() => void updateOwnPresence(user.status || "available", presenceMessage.trim() || null, appearingOffline ? "visible" : "invisible")}
          >
            <span className="taskbar-account-action-icon-v546"><ClusterIcon name={appearingOffline ? "cloud-off" : "cloud"} /></span>
            <span><strong>{appearingOffline ? "Become visible" : "Appear offline"}</strong></span>
          </ClusterButton>
          <div className="taskbar-presence-message-v228 taskbar-presence-message-v546">
            <ClusterTextInput value={presenceMessage} onChange={(event) => setPresenceMessage(event.target.value)} placeholder="Add a status message" maxLength={160} aria-label="Status message" />
            {presenceMessage && (
              <ClusterButton unstyled type="button" className="taskbar-status-clear-v546" onClick={() => { setPresenceMessage(""); void updateOwnPresence(user.status || "available", null); }} disabled={presenceBusy}>
                Clear
              </ClusterButton>
            )}
            <ClusterButton unstyled type="button" className="taskbar-status-save-v546" onClick={() => void updateOwnPresence()} disabled={presenceBusy}>
              Save
            </ClusterButton>
          </div>
        </section>

        <section className="taskbar-account-section-v546" aria-labelledby="taskbar-account-heading">
          <div className="taskbar-account-section-heading-v546"><span id="taskbar-account-heading">Account</span></div>
          <div className="taskbar-account-actions-v546">
            <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); onOpenProfile(); }}>
              <span className="taskbar-account-action-icon-v546"><ClusterIcon name="user" /></span>
              <span><strong>My profile</strong></span>
              <ClusterIcon name="chevron-right" className="taskbar-account-action-chevron-v546" />
            </ClusterButton>
            <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); window.location.hash = navigationHash(createNavigationState("myRecords")); }}>
              <span className="taskbar-account-action-icon-v546"><ClusterIcon name="records" /></span>
              <span><strong>My records</strong></span>
              <ClusterIcon name="chevron-right" className="taskbar-account-action-chevron-v546" />
            </ClusterButton>
            <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); window.location.hash = navigationHash(createNavigationState("downloads")); }}>
              <span className="taskbar-account-action-icon-v546"><ClusterIcon name="download" /></span>
              <span><strong>Downloads</strong></span>
              <ClusterIcon name="chevron-right" className="taskbar-account-action-chevron-v546" />
            </ClusterButton>
            <TaskbarPinChooser pinned={pinnedTools} available={pinnableTools} projectTabs={projectTabsShown} onTogglePin={onTogglePinnedTool} onToggleProjectTabs={onToggleProjectTabs} />
            {canSeeSettings && (
              <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); onOpenSettings(); }}>
                <span className="taskbar-account-action-icon-v546"><ClusterIcon name="settings" /></span>
                <span><strong>Settings</strong></span>
                <ClusterIcon name="chevron-right" className="taskbar-account-action-chevron-v546" />
              </ClusterButton>
            )}
            {canSeePeople && (
              <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); onOpenPeople(); }}>
                <span className="taskbar-account-action-icon-v546"><ClusterIcon name="users" /></span>
                <span><strong>People</strong></span>
                <ClusterIcon name="chevron-right" className="taskbar-account-action-chevron-v546" />
              </ClusterButton>
            )}
            {user.isAdmin && (
              <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); onOpenUserAdmin(); }}>
                <span className="taskbar-account-action-icon-v546"><ClusterIcon name="tools" /></span>
                <span><strong>User administration</strong></span>
                <ClusterIcon name="chevron-right" className="taskbar-account-action-chevron-v546" />
              </ClusterButton>
            )}
          </div>
        </section>

        <section className="taskbar-account-section-v546 taskbar-account-section-utility-v546" aria-labelledby="taskbar-utility-heading">
          <div className="taskbar-account-section-heading-v546"><span id="taskbar-utility-heading">Current workspace</span></div>
          <div className="taskbar-account-utility-actions-v546" aria-busy={accountUtilityBusy}>
            <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); window.dispatchEvent(new Event(CLUSTER_OPEN_CONTEXTUAL_HELP_EVENT)); }}>
              <ClusterIcon name="book" />
              <span>Info</span>
            </ClusterButton>
            <ClusterButton unstyled type="button" disabled={accountUtilityBusy} onClick={() => { const shareable = `${window.location.origin}${window.location.pathname}${window.location.hash}`; invokeAccountUtility(() => copyClusterText(shareable), "Could not copy the workspace link. Check clipboard permissions and try again."); }}>
              <ClusterIcon name="link" />
              <span>Copy link to current view</span>
            </ClusterButton>
            {detachableWorkspaceRoute && typeof window !== "undefined" && window.clusterDesktop?.openWorkspaceWindow && (
              <ClusterButton unstyled type="button" disabled={accountUtilityBusy} onClick={() => invokeAccountUtility(() => openCurrentWorkInDesktopWindow(currentRoute || screen, "Cluster workspace"), "The desktop window could not be opened. Your current workspace is unchanged.")}>
                <ClusterIcon name="panel-open" />
                <span>Open current work in new window</span>
              </ClusterButton>
            )}
            {typeof window !== "undefined" && window.clusterDesktop?.showConnection && (
              <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); void window.clusterDesktop?.showConnection?.(); }}>
                <ClusterIcon name="operations" />
                <span>Switch server</span>
              </ClusterButton>
            )}
            {accountUtilityError && <div role="alert" className="taskbar-account-utility-error-v546">{accountUtilityError}</div>}
          </div>
        </section>

        <div className="taskbar-account-signout-v546">
          {nativeShell ? <ClusterButton unstyled type="button" onClick={() => { setUserMenuOpen(false); switchServer(); }}>
            <span className="taskbar-account-action-icon-v546"><ClusterIcon name="sync" /></span>
            <span><strong>Switch server</strong></span>
          </ClusterButton> : null}
          <ClusterButton unstyled type="button" className="danger" onClick={() => { setUserMenuOpen(false); onLogout(); }}>
            <span className="taskbar-account-action-icon-v546"><ClusterIcon name="forward" /></span>
            <span><strong>Sign out</strong></span>
          </ClusterButton>
        </div>
      </ClusterFloatingSurface>
    </div>
  );
  return (
    <>
      <MobileViewportRuntime />
      <ClusterTaskbar searchOpen={commandPaletteOpen}
        left={<>
            {/* The saved context follows you around, so offering it anywhere but Home just repeats the current page. */}
            <TaskbarHistory resumeContext={screen === "dashboard" && resumeContext?.screen !== "dashboard" ? resumeContext : null} onResumeContext={onResumeContext} onClearResumeContext={onClearResumeContext} />
            {canSeeNotifications && (
              <div className="cl-tb-menu">
                <ClusterButton ref={notificationMenuTriggerRef} unstyled type="button" className={`cl-tb-action cl-tb-action--icon notifications severity-${notificationSeverity} ${screen === "inbox" || notificationMenuOpen ? "is-active" : ""}`} onClick={() => { setNotificationMenuOpen((open) => !open); setUserMenuOpen(false); setTicketMenuOpen(false); }} title={notificationBadgeLabel} aria-label={`Notifications, ${notificationBadgeLabel}`} aria-haspopup="dialog" aria-expanded={notificationMenuOpen}>
                  <ClusterIcon name="bell" className="cl-tb-action__icon" />
                  <span className={`cl-tb-badge severity-${notificationSeverity} ${notificationCount ? "" : "empty"}`} aria-hidden="true">{notificationCount > 99 ? "99+" : notificationCount}</span>
                </ClusterButton>
                <NotificationPanel open={notificationMenuOpen} anchorRef={notificationMenuTriggerRef} initialLayout={notificationLayout(settings)} canOpen={notificationCanOpen} onOpenItem={followNotification}
                  onOpenPage={onOpenNotifications} onOpenSettings={onOpenNotificationSettings} onClose={() => setNotificationMenuOpen(false)} />
              </div>
            )}
            {canSeeTickets && (
              <div className="cl-tb-menu">
                <ClusterButton ref={ticketMenuTriggerRef} unstyled type="button"
                  className={`cl-tb-action cl-tb-action--icon tickets ${screen === "tickets" || ticketMenuOpen ? "is-active" : ""}`}
                  onClick={() => {
                    setTicketMenuOpen((open) => !open);
                    setUserMenuOpen(false);
                    setNotificationMenuOpen(false);
                  }}
                  title={ticketsWaiting ? `Tickets · ${ticketsWaiting} waiting` : "Tickets"}
                  aria-label={ticketsWaiting ? `Tickets, ${ticketsWaiting} waiting` : "Tickets"}
                  aria-haspopup="dialog"
                  aria-expanded={ticketMenuOpen}
                >
                  <ClusterIcon name="ticket" className="cl-tb-action__icon" />
                  <span className={`cl-tb-badge ${ticketsWaiting ? "" : "empty"}`} aria-hidden="true">
                    {ticketsWaiting > 99 ? "99+" : ticketsWaiting}
                  </span>
                </ClusterButton>
                <ClusterFloatingSurface
                  open={ticketMenuOpen}
                  anchorRef={ticketMenuTriggerRef}
                  placement="bottom-start"
                  mobileMode="sheet"
                  className="taskbar-ticket-dropdown-v254 taskbar-floating-menu-v522"
                  label="Your tickets"
                  canDismiss={() => !ticketCreateIntentRef.current.inFlight}
                  onDismiss={() => { if (!ticketCreateIntentRef.current.inFlight) setTicketMenuOpen(false); }}
                >
                    <header>
                      <div>
                        <strong>My tickets</strong>
                        <span>{personalTickets.length} open</span>
                      </div>
                      <ClusterButton type="button" className="" onClick={() => void loadPersonalTickets()} disabled={ticketLoading} variant="quiet" size="compact">
                        {ticketLoading ? "Loading…" : "Refresh"}
                      </ClusterButton>
                    </header>
                    <div className="taskbar-ticket-actions-v254">
                      <ClusterButton
                        type="button"
                        className=""
                        onClick={() => {
                          if (ticketCreateIntentRef.current.inFlight) return;
                          if (ticketCreateOpen) {
                            setTicketCreateOpen(false);
                          } else {
                            // Only explicit New ticket starts a fresh receipt lifetime.
                            ticketCreateIntentRef.current.reset();
                            setTicketCreateOpen(true);
                          }
                          setTicketStatus("");
                        }}
                        disabled={ticketSaving}
                       variant="primary">
                        {ticketCreateOpen ? "Cancel" : "New ticket"}
                      </ClusterButton>
                      <ClusterButton type="button" className="" onClick={() => { if (!ticketCreateIntentRef.current.inFlight) openPersonalTickets(); }} disabled={ticketSaving} variant="secondary">
                        Open my tickets
                      </ClusterButton>
                    </div>
                    {ticketCreateOpen && (
                      <div className="taskbar-ticket-create-v254">
                        <label>
                          Title
                          <ClusterTextInput
                            value={ticketDraft.title}
                            onChange={(event) =>
                              setTicketDraft((current) => ({
                                ...current,
                                title: event.target.value,
                              }))
                            }
                            placeholder="What needs attention?"
                            maxLength={300}
                            autoFocus
                          />
                        </label>
                        <div>
                          <label>
                            Priority
                            <ClusterNativeSelect
                              value={ticketDraft.priority}
                              onChange={(event) =>
                                setTicketDraft((current) => ({
                                  ...current,
                                  priority: event.target.value as Priority,
                                }))
                              }
                            >
                              {PRIORITY_CREATE_OPTIONS.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </ClusterNativeSelect>
                          </label>
                          <label>
                            Project
                            <ClusterNativeSelect
                              value={ticketDraft.projectId}
                              onChange={(event) =>
                                setTicketDraft((current) => ({
                                  ...current,
                                  projectId: event.target.value,
                                  boardId: "",
                                  listId: "",
                                }))
                              }
                            >
                              <option value="">Studio ticket</option>
                              {projects.map((project) => (
                                <option key={project.id} value={project.id}>
                                  {project.name}
                                </option>
                              ))}
                            </ClusterNativeSelect>
                          </label>
                        </div>
                        {ticketDraft.projectId && <div className="form-grid two-column">
                          <label>
                            Ticket destination Board
                            <ClusterNativeSelect value={ticketDraft.boardId} onChange={(event) => setTicketDraft((current) => ({ ...current, boardId: event.target.value, listId: "" }))}>
                              <option value="">Choose Board...</option>
                              {ticketBoardOptions.filter((board) => board.project.id === ticketDraft.projectId).map((board) => <option key={board.id} value={board.id}>{board.name}</option>)}
                            </ClusterNativeSelect>
                          </label>
                          <label>
                            Destination List
                            <ClusterNativeSelect value={ticketDraft.listId} disabled={!ticketDraft.boardId} onChange={(event) => setTicketDraft((current) => ({ ...current, listId: event.target.value }))}>
                              <option value="">Choose active List...</option>
                              {ticketBoardOptions.find((board) => board.id === ticketDraft.boardId)?.lists.filter((list) => !list.isDone).map((list) => <option key={list.id} value={list.id}>{list.title}</option>)}
                            </ClusterNativeSelect>
                          </label>
                        </div>}
                        <label>
                          Details
                          <ClusterTextArea
                            value={ticketDraft.description}
                            onChange={(event) =>
                              setTicketDraft((current) => ({
                                ...current,
                                description: event.target.value,
                              }))
                            }
                            placeholder="Optional context"
                            rows={3}
                            maxLength={100000}
                          />
                        </label>
                        <ClusterButton type="button" className="" onClick={() => void submitPersonalTicket()} disabled={ticketSaving || !ticketDraft.title.trim()} busy={ticketSaving} variant="primary">
                          {ticketSaving ? "Submitting…" : "Submit ticket"}
                        </ClusterButton>
                      </div>
                    )}
                    {ticketStatus && <p className="taskbar-ticket-status-v254">{ticketStatus}</p>}
                    <div className="taskbar-ticket-list-v254">
                      {personalTickets.length ? (
                        personalTickets.slice(0, 8).map((ticket) => (
                          <ClusterButton unstyled type="button" key={ticket.id} onClick={() => openPersonalTickets(ticket.title)}>
                            <span className={`priority-dot-v254 ${ticket.priority}`} aria-hidden="true" />
                            <strong>{ticket.title}</strong>
                            <em>
                              {ticket.projectName} · {ticket.listTitle}
                            </em>
                            {ticket.dueDate && <small>Due {compactDateTime(ticket.dueDate)}</small>}
                          </ClusterButton>
                        ))
                      ) : (
                        <div className="taskbar-ticket-empty-v254">
                          <span>No open tickets</span>
                        </div>
                      )}
                    </div>
                </ClusterFloatingSurface>
              </div>
            )}
            <TaskbarPinnedTools pinned={pinnedTools} screen={screen} onOpen={onOpenPinnedTool} />
            <ClusterButton unstyled type="button" className="cl-tb-action cl-tb-action--icon cl-tb-create" onClick={onOpenQuickCreate} title="Quick create" aria-label="Quick create">
              <ClusterIcon name="plus" className="cl-tb-action__icon" />
            </ClusterButton>
          </>}
        tabs={projectTabsShown && <TaskbarProjectTabs projects={projects} openProjectIds={openProjectIds} pinnedProjectIds={pinnedProjectIds} activeProjectId={activeProjectId} screen={screen} canSeeProjects={canSeeProjects} onOpenProject={onOpenProject} onOpenProjects={onOpenProjects} onOpenMyWork={onOpenMyWork} onToggleProjectPin={onToggleProjectPin} onMoveProjectTab={onMoveProjectTab} onCloseOtherProjects={onCloseOtherProjects} onCloseProject={onCloseProject} />}
        utilities={<>
            <TaskbarTransferCenter />
            <ClusterButton unstyled type="button" id="cluster-taskbar-search-trigger" className="cl-tb-action cl-tb-command" onClick={onOpenCommandPalette} title={commandPaletteOpen ? "Close search" : "Search Cluster and run commands"} aria-label={commandPaletteOpen ? "Close search" : "Search Cluster and run commands"} aria-expanded={commandPaletteOpen} aria-controls={commandPaletteOpen ? "cluster-command-palette" : undefined}>
              <ClusterIcon name={commandPaletteOpen ? "close" : "search"} className="cl-tb-action__icon" />
              <span className="cl-tb-action__label">Search</span>
              <kbd className="cl-tb-action__hotkey">{settings.userCommandPaletteHotkey || "Ctrl+K"}</kbd>
            </ClusterButton>
            {taskbarUserMenu}
          </>}
      >
      </ClusterTaskbar>
      <MobilePrimaryNavigation
        screen={screen}
        canSeeProjects={canSeeProjects}
        canSeeMyWork={canSeeMyWork}
        canSeeNotifications={canSeeNotifications}
        notificationCount={notificationCount}
        searchOpen={commandPaletteOpen}
        onOpenHome={onOpenHome}
        onOpenProjects={onOpenProjects}
        onOpenMyWork={onOpenMyWork}
        onOpenQuickCreate={onOpenQuickCreate}
        onOpenSearch={() => { setUserMenuOpen(false); setNotificationMenuOpen(false); setTicketMenuOpen(false); onOpenCommandPalette(); }}
        onOpenNavigation={() => { setUserMenuOpen(false); setNotificationMenuOpen(false); setTicketMenuOpen(false); onOpenNavigation(); }}
      />
    </>
  );
}

