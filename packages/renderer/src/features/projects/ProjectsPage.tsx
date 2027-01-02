import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { useServerState } from "../../core/server-state";
import { showToast } from "../../core/toasts";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterFilterPopover } from "../../components/ClusterFilterPopover";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterStatus } from "../../components/ClusterStatus";
import { ClusterToggle } from "../../components/ClusterToggle";
import { LibraryIcon } from "../../components/LibraryIcon";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { WorkTrendPanel } from "../trends/TrendPanels";
import { ItemPicker } from "../picker";
import type { Project } from "../application/application-models";
import { Crew, ProjectCard, ProjectCover, type CardActions } from "./ProjectCard";
import { ProjectDates } from "./ProjectDates";
import { ProjectSteps } from "./ProjectSteps";
import { ProjectsTable } from "./ProjectsTable";
import { closedLabel, groupProjects, isClosed, needsYou, openTab, useProjectOrder, usePeopleNames, useProjectsBoard, type BoardProject, type GroupBy } from "./projects-board";
import { CHANNEL_TABS, useChannels, useConnectNotice, type ChannelTab, type Series } from "../youtube/channel-data";
import { CHANNEL_VIDEO_OPEN_EVENT, peekPendingChannelVideo, takePendingChannel, takePendingChannelVideo } from "../youtube/youtube-navigation";
import "./projects-page.css";

const ChannelPlace = lazy(() => import("../youtube/ChannelPlace").then((module) => ({ default: module.ChannelPlace })));
const ChannelsPlace = lazy(() => import("../youtube/ChannelPlace").then((module) => ({ default: module.ChannelsPlace })));
const NextEpisodeDialog = lazy(() => import("../youtube/NextEpisode").then((module) => ({ default: module.NextEpisodeDialog })));

type View = "cards" | "steps" | "timeline" | "table";
/** "all", "channels", "studio", or a channel. */
type Look = { view: View; group: GroupBy; typeId: string; place: string; tab: ChannelTab };
const VIEWS = [["cards", "Cards", "layout-grid"], ["steps", "Steps", "layout-kanban"], ["timeline", "Timeline", "timeline"]] as const;
const GROUPS: Array<{ value: GroupBy; label: string }> = [{ value: "series", label: "Series" }, { value: "channel", label: "Channel" }, { value: "type", label: "Type" }, { value: "department", label: "Department" }, { value: "none", label: "No groups" }];
const LOOK: Look = { view: "cards", group: "series", typeId: "", place: "all", tab: "projects" };

export type ProjectsPageProps = { projects: Project[]; currentUserId: string; isAdmin: boolean; onOpenProject: (projectId: string) => void; onOpenBoard: (boardId: string) => void; onReloadProjects: () => Promise<void> | void; onCreateProject: () => void; /** Opened from a link to Channels. */ start?: "channels" };

export function ProjectsPage({ projects: known, currentUserId, isAdmin, onOpenProject, onOpenBoard, onReloadProjects, onCreateProject, start }: ProjectsPageProps) {
  const { board, setBoard, error, load } = useProjectsBoard(useMemo(() => known.map((project) => `${project.id}:${project.revision}`).join(), [known]));
  const [look, setLook] = useServerState<Look>("user", "projects.look", LOOK, { merge: (value) => ({ ...LOOK, ...(value && typeof value === "object" ? value as Partial<Look> : {}) }) });
  const { overview, denied, reload: reloadChannels } = useChannels(), [notice, setNotice] = useConnectNotice();
  // A link to Channels opens there without changing where someone left the page; so does a video from a notification.
  const [visit, setVisit] = useState<string | null>(() => start === "channels" ? "channels" : null);
  useEffect(() => { if (start === "channels") setVisit((current) => current ?? "channels"); }, [start]);
  const [making, setMaking] = useState<Series | null>(null);
  const wanted = visit ?? look.place, channel = overview?.channels.find((entry) => entry.id === wanted) || null, place = wanted === "channels" ? denied ? "all" : "channels" : wanted === "studio" ? "studio" : channel || board?.channels.some((entry) => entry.id === wanted) ? wanted : "all";
  const tab: ChannelTab = channel && CHANNEL_TABS.includes(look.tab) ? look.tab : "projects", goTo = (next: string, nextTab: ChannelTab = "projects") => { setVisit(null); setLook((current) => ({ ...current, place: next, tab: nextTab })); }, setTab = useCallback((next: ChannelTab) => setLook((current) => ({ ...current, ...(visit && visit !== "channels" ? { place: visit } : {}), tab: next })), [setLook, visit]);
  useEffect(() => {
    // Which channel a video is on is only known to the server.
    const open = () => { const videoId = peekPendingChannelVideo(), channelId = takePendingChannel(); if (channelId) setVisit(channelId); if (videoId) void api<{ channelId: string }>(`/api/youtube/videos/${videoId}/where`).then((result) => { setVisit(result.channelId); setLook((current) => ({ ...current, tab: "videos" })); }).catch(() => { takePendingChannelVideo(); setVisit("channels"); }); };
    open(); window.addEventListener(CHANNEL_VIDEO_OPEN_EVENT, open); return () => window.removeEventListener(CHANNEL_VIDEO_OPEN_EVENT, open);
  }, [setLook]);
  useEffect(() => { if (notice) setVisit("channels"); }, [notice]);
  const { stars, star, compare } = useProjectOrder(), names = usePeopleNames();
  const [query, setQuery] = useState(""), needle = useDeferredValue(query.trim().toLowerCase());
  const [typeId, setTypeId] = useState(""), [departmentId, setDepartmentId] = useState(""), [mine, setMine] = useState(false), [waitingOnly, setWaitingOnly] = useState(false);
  const [stats, setStats] = useState(false);
  const [cover, setCover] = useState<BoardProject | null>(null);
  const search = useRef<HTMLInputElement | null>(null);
  useEffect(() => { const onKey = (event: KeyboardEvent) => { if (event.key !== "/" || event.ctrlKey || event.metaKey || (event.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']")) return; event.preventDefault(); search.current?.focus(); }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, []);

  const every = useMemo(() => [...(board?.projects || [])].sort(compare), [board, compare]);
  const all = useMemo(() => place === "all" || place === "channels" ? every : every.filter((project) => place === "studio" ? !project.channelId : project.channelId === place), [every, place]);
  const shown = useMemo(() => all.filter((project) => (!needle || [project.name, project.description, project.typeLabel, project.series?.name, project.department?.name, project.channel?.name].some((value) => value?.toLowerCase().includes(needle)))
    && (!typeId || project.typeId === typeId) && (!departmentId || project.department?.id === departmentId) && (!mine || project.crewIds.includes(currentUserId)) && (!waitingOnly || needsYou(project).length > 0)), [all, needle, typeId, departmentId, mine, waitingOnly, currentUserId]);
  const open = shown.filter((project) => !isClosed(project)), closed = shown.filter(isClosed);
  const departments = useMemo(() => [...new Map(all.flatMap((project) => project.department ? [[project.department.id, project.department.name] as const] : [])).entries()], [all]);
  const filters = Number(Boolean(typeId)) + Number(Boolean(departmentId)) + Number(mine) + Number(waitingOnly);
  const clear = () => { setQuery(""); setTypeId(""); setDepartmentId(""); setMine(false); setWaitingOnly(false); };

  /** Change a project, then show what's saved. */
  async function attempt(work: () => Promise<unknown>) {
    try { await work(); } catch (reason) { const problem = apiErrorPresentation(reason); showToast({ tone: "danger", title: problem.message, duration: 6_000 }); }
    await Promise.all([load(), onReloadProjects()]);
  }
  const setup = (project: BoardProject, body: Record<string, unknown>) => attempt(() => api(`/api/projects/${project.id}/setup`, { method: "PATCH", body: JSON.stringify(body) }));
  function move(project: BoardProject, to: string | null) {
    const at = to === null ? project.steps.length : project.steps.findIndex((step) => step.key === to), now = new Date().toISOString();
    setBoard((current) => current && { ...current, projects: current.projects.map((entry) => entry.id === project.id ? { ...entry, current: to, steps: entry.steps.map((step, index) => ({ ...step, doneAt: index < at ? step.doneAt || now : null })) } : entry) });
    void attempt(() => api(`/api/projects/${project.id}/step`, { method: "POST", body: JSON.stringify({ to }) }));
  }
  async function newSeries(project: BoardProject) {
    const name = await promptCluster({ title: "New series", message: "", label: "Name", initialValue: "", confirmLabel: "Create" });
    if (name?.trim()) await attempt(() => api("/api/project-series", { method: "POST", body: JSON.stringify({ name: name.trim(), projectId: project.id }) }));
  }
  function restore(project: BoardProject) {
    const send = (path: string, method: string, body: Record<string, unknown>) => attempt(() => api(`/api/projects/${project.id}${path}`, { method, body: JSON.stringify({ ...body, expectedRevision: project.revision }) }));
    if (project.archived) return send("", "PATCH", { archived: false });
    if (project.status === "paused") return send("", "PATCH", { status: "active" });
    return send("/lifecycle", "POST", { action: project.status === "cancelled" ? "reactivate" : "reopen", reason: null });
  }
  async function remove(project: BoardProject) {
    if (await confirmCluster({ title: `Delete ${project.name}?`, message: "Its boards, cards and whiteboards go with it. This can't be undone.", confirmLabel: "Delete project", tone: "danger" })) await attempt(() => api(`/api/projects/${project.id}`, { method: "DELETE", body: JSON.stringify({ expectedRevision: project.revision }) }));
  }
  const menu = (project: BoardProject): ClusterActionMenuItem[] => [
    { id: "open", label: "Open", icon: "project", onSelect: () => onOpenProject(project.id) },
    { id: "star", label: stars.has(project.id) ? "Unstar" : "Star", icon: stars.has(project.id) ? "star-filled" : "star", onSelect: () => star(project.id) },
    ...(isClosed(project) ? [{ id: "restore", label: "Bring back", icon: "undo" as const, separatorBefore: true, onSelect: () => void restore(project) }, ...(isAdmin ? [{ id: "delete", label: "Delete", icon: "trash" as const, danger: true, onSelect: () => void remove(project) }] : [])] : [
      { id: "cover", label: "Change cover", icon: "image", separatorBefore: true, onSelect: () => setCover(project) },
      ...(board?.channels.length ? [{ id: "channel", label: "Channel", icon: "video" as const, items: [...board.channels.map((entry) => ({ id: entry.id, label: entry.name, checked: project.channelId === entry.id, onSelect: () => void setup(project, { channelId: entry.id }) })), { id: "none", label: "None, it's studio work", checked: !project.channelId, separatorBefore: true, onSelect: () => void setup(project, { channelId: null }) }] }] : []),
      ...(board?.series.length ? [{ id: "series", label: "Series", icon: "playlist" as const, items: board.series.filter((series) => !series.channelId || !project.channelId || series.channelId === project.channelId || series.id === project.series?.id).slice(0, 20).map((series) => ({ id: series.id, label: series.name, checked: series.id === project.series?.id, onSelect: () => void setup(project, { seriesId: series.id === project.series?.id ? null : series.id }) })) }] : []),
      { id: "newseries", label: "New series", icon: "plus", onSelect: () => void newSeries(project) },
      { id: "setup", label: "Modules and steps", icon: "settings", separatorBefore: true, onSelect: () => openTab(project.id, "settings") },
    ] as ClusterActionMenuItem[]),
  ];
  const actions: CardActions = { open: onOpenProject, openBoard: onOpenBoard, menu, star, starred: (id) => stars.has(id), nameOf: (id) => names.get(id) || "" };
  const usedTypes = (board?.types || []).filter((type) => all.some((project) => project.typeId === type.id && !isClosed(project)));
  const stepsType = usedTypes.find((type) => type.id === look.typeId) || [...usedTypes].sort((a, b) => all.filter((project) => project.typeId === b.id).length - all.filter((project) => project.typeId === a.id).length)[0];
  const groups = groupProjects(open, look.group);

  const list = () => <>
    {stats ? <WorkTrendPanel /> : null}
    {!board ? error ? <ClusterEmptyState kind="restricted" title={error} actions={<ClusterButton onClick={() => void load()}>Try again</ClusterButton>} /> : <ClusterStatus state="loading">Loading projects…</ClusterStatus>
      : !all.length && place !== "all" ? <ClusterEmptyState kind="filtered" compact title={place === "studio" ? "Every project is for a channel" : "No projects for this channel yet"} />
      : !all.length ? <ClusterEmptyState kind="first-use" icon="project" title="No projects yet" description={isAdmin ? undefined : "An admin or project lead adds you to one."} actions={isAdmin ? <ClusterButton variant="primary" onClick={onCreateProject}>New project</ClusterButton> : undefined} />
      : !shown.length ? <ClusterEmptyState kind="filtered" compact title="Nothing matches" actions={<ClusterButton size="compact" onClick={clear}>Clear</ClusterButton>} />
      : look.view === "table" ? <ProjectsTable projects={shown} actions={actions} isAdmin={isAdmin} search={query.trim()} />
      : <>
        {look.view === "cards" && open.length ? <div className="prj-groups">{groups.map((group) => <section key={group.key || "rest"} className="prj-section" data-size={group.projects.length < 3 && group.label ? group.projects.length : undefined}>{group.label ? <h2>{group.label}<small>{group.projects.length}</small>{isAdmin && look.group === "series" && board.series.find((series) => series.id === group.key)?.channelId ? <button type="button" title={`Next in ${group.label}`} onClick={() => { const series = board.series.find((entry) => entry.id === group.key)!; setMaking({ ...series, playlistId: null, template: {}, about: null, total: 0, episodes: [] }); }}><ClusterIcon name="plus" />Next</button> : null}</h2> : null}<div className="prj-cards">{group.projects.map((project) => <ProjectCard key={project.id} project={project} actions={actions} />)}</div></section>)}</div> : null}
        {look.view === "steps" && stepsType ? <>
          {usedTypes.length > 1 ? <nav className="prj-types" aria-label="Project type">{usedTypes.map((type) => <button key={type.id} type="button" aria-pressed={type.id === stepsType.id} onClick={() => setLook((current) => ({ ...current, typeId: type.id }))}>{type.label}<small>{open.filter((project) => project.typeId === type.id).length}</small></button>)}</nav> : null}
          <ProjectSteps type={stepsType} projects={open.filter((project) => project.typeId === stepsType.id)} actions={actions} onMove={move} />
        </> : null}
        {look.view === "timeline" && open.length ? <ProjectDates groups={groups} actions={actions} /> : null}
        {closed.length ? <details className="prj-closed" open={Boolean(needle) || undefined}><summary>Finished and archived<small>{closed.length}</small></summary><ul>{closed.map((project) => <li key={project.id}>
          <button type="button" onClick={() => onOpenProject(project.id)}><ProjectCover project={project} /><span><b>{project.name}</b><small>{closedLabel(project)} · {project.typeLabel}</small></span><Crew project={project} nameOf={actions.nameOf} max={3} /></button>
          <ClusterActionMenu label={`${project.name} actions`} iconOnly items={menu(project)} />
        </li>)}</ul></details> : null}
      </>}
  </>;

  return <section className="page prj">
    <ToolPageHeader title="Projects" actions={place === "channels" || tab !== "projects" ? undefined : <>
      <ClusterSegmentedControl label="View" value={look.view} onChange={(view) => setLook((current) => ({ ...current, view }))} options={VIEWS.map(([value, label, icon]) => ({ value: value as View, title: label, label: <span className="prj-view"><LibraryIcon set="tabler" name={icon} /><span>{label}</span></span> }))} />
      {look.view === "cards" || look.view === "timeline" ? <ClusterSelect className="prj-group" ariaLabel="Group by" value={look.group} onChange={(group) => setLook((current) => ({ ...current, group: group as GroupBy }))} options={GROUPS} /> : null}
      <ClusterSearchField className="prj-search" ref={search} value={query} placeholder="Search" aria-label="Search projects" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); event.currentTarget.blur(); } if (event.key === "Enter" && needle && shown[0]) onOpenProject(shown[0].id); }} />
      <ClusterFilterPopover label="Filter" count={filters}><div className="prj-filters">
        {look.view === "steps" ? null : <label><span>Type</span><ClusterSelect ariaLabel="Type" value={typeId} onChange={setTypeId} options={[{ value: "", label: "Any" }, ...(board?.types || []).map((type) => ({ value: type.id, label: type.label }))]} /></label>}
        {departments.length ? <label><span>Department</span><ClusterSelect ariaLabel="Department" value={departmentId} onChange={setDepartmentId} options={[{ value: "", label: "Any" }, ...departments.map(([value, label]) => ({ value, label }))]} /></label> : null}
        <ClusterToggle checked={mine} onCheckedChange={setMine} label="I'm on the crew" />
        <ClusterToggle checked={waitingOnly} onCheckedChange={setWaitingOnly} label="Waiting on me" />
        {filters ? <ClusterButton size="compact" variant="quiet" onClick={clear}>Clear</ClusterButton> : null}
      </div></ClusterFilterPopover>
      <ClusterIconButton size="compact" label="Stats" aria-pressed={stats} selected={stats} onClick={() => setStats(!stats)}><ClusterIcon name="chart" /></ClusterIconButton>
      <ClusterActionMenu label="More" iconOnly items={[{ id: "table", label: "Table", description: "Every column, import and export", icon: "grid", checked: look.view === "table", onSelect: () => setLook((current) => ({ ...current, view: current.view === "table" ? "cards" : "table" })) }]} />
      {isAdmin ? <ClusterButton variant="primary" size="compact" onClick={onCreateProject}><ClusterIcon name="plus" />New project</ClusterButton> : null}
    </>} />
    {board?.channels.length || overview?.canManage ? <nav className="prj-places" aria-label="Whose projects">
      {([["all", "All", "grid"], ...(denied ? [] : [["channels", "Channels", "video"]]), ...(board?.channels.length ? [["studio", "Studio", "project"]] : [])] as Array<[string, string, "grid" | "video" | "project"]>).map(([value, label, icon]) => <button key={value} type="button" aria-current={place === value || undefined} onClick={() => goTo(value)}><ClusterIcon name={icon} />{label}</button>)}
      {board?.channels.length ? <i aria-hidden="true" /> : null}
      {board?.channels.map((entry) => <button key={entry.id} type="button" aria-current={place === entry.id || undefined} title={entry.isMain ? `${entry.title}, your main channel` : entry.title} onClick={() => goTo(entry.id, place === entry.id ? "projects" : overview?.channels.some((known) => known.id === place) ? tab : "projects")}>{entry.thumbnailUrl ? <img src={entry.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : <ClusterIcon name="video" />}{entry.name}{entry.isMain ? <ClusterIcon name="star-filled" /> : null}</button>)}
    </nav> : null}
    {notice ? <p className="prj-notice" data-tone={notice.tone} role="status">{notice.text}<button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><ClusterIcon name="close" /></button></p> : null}
    {place === "channels" ? <Suspense fallback={<ClusterStatus state="loading">Loading channels…</ClusterStatus>}><ChannelsPlace overview={overview} onOpen={(id, next) => goTo(id, next)} onReload={() => void reloadChannels()} /></Suspense>
      : channel && overview ? <Suspense fallback={<ClusterStatus state="loading">Loading…</ClusterStatus>}><ChannelPlace key={channel.id} channel={channel} overview={overview} tab={tab} onTab={setTab} projects={every} currentUserId={currentUserId} onReload={() => { void reloadChannels(); void load(); }} onOpenProject={onOpenProject} onProjectMade={(id) => { void Promise.all([load(), onReloadProjects()]).then(() => onOpenProject(id)); }}>{list()}</ChannelPlace></Suspense>
      : list()}
    {making ? <Suspense fallback={null}><NextEpisodeDialog channelId={making.channelId || ""} series={making} all={[]} currentUserId={currentUserId} onClose={() => setMaking(null)} onMade={(id) => { setMaking(null); void Promise.all([load(), onReloadProjects()]).then(() => onOpenProject(id)); }} /></Suspense> : null}
    {cover ? <ItemPicker filesOnly accept="image/*" title={`Cover for ${cover.name}`} action="Use" onClose={() => setCover(null)} onChoose={(items) => { const file = items[0]?.library, project = cover; setCover(null); if (file) void setup(project, { coverItemId: file.id }); }} /> : null}
  </section>;
}
