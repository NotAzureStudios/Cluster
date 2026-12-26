import { useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { screenLabel, type AppScreen } from "../../core/navigation";
import { TaskbarAction } from "./ShellPrimitives";
import { MAX_PINNED_TOOLS, pinnedToolIcon } from "./pinned-tools";

/* Pinned pages sit on the taskbar in Alt+1–9 order. What's on it is chosen in the account menu. */
export function TaskbarPinnedTools({ pinned, screen, onOpen }: { pinned: AppScreen[]; screen: AppScreen; onOpen: (screen: AppScreen) => void }) {
  if (!pinned.length) return null;
  return <div className="cl-tb-pins" role="group" aria-label="Pinned pages">
    {pinned.map((item, index) => <TaskbarAction
      key={item}
      icon={pinnedToolIcon(item)}
      className="cl-tb-pins__tool"
      active={screen === item}
      title={`${screenLabel(item)} · Alt+${index + 1}`}
      ariaLabel={screenLabel(item)}
      onClick={() => onOpen(item)}
    />)}
  </div>;
}

/** The account menu's Toolbar row: open projects and pages, each on or off. */
export function TaskbarPinChooser({ pinned, available, projectTabs, onTogglePin, onToggleProjectTabs }: { pinned: AppScreen[]; available: AppScreen[]; projectTabs?: boolean; onTogglePin: (screen: AppScreen) => void | Promise<void>; onToggleProjectTabs: () => void | Promise<void> }) {
  const [open, setOpen] = useState(false), [failed, setFailed] = useState(false);
  const full = pinned.length >= MAX_PINNED_TOOLS;
  const save = (work: () => void | Promise<void>) => { setFailed(false); void Promise.resolve(work()).catch(() => setFailed(true)); };
  return <>
    <ClusterButton unstyled type="button" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
      <span className="taskbar-account-action-icon-v546"><ClusterIcon name="pin" /></span>
      <span><strong>Pin to toolbar</strong></span>
      <ClusterIcon name={open ? "chevron-down" : "chevron-right"} className="taskbar-account-action-chevron-v546" />
    </ClusterButton>
    {open ? <div className="cl-pin-chooser" role="group" aria-label="On the toolbar">
      <ClusterButton unstyled type="button" aria-pressed={projectTabs} onClick={() => save(onToggleProjectTabs)}><ClusterIcon name="project" /><span>Open projects</span></ClusterButton>
      {available.map((item) => <ClusterButton unstyled type="button" key={item} aria-pressed={pinned.includes(item)} disabled={full && !pinned.includes(item)} title={full && !pinned.includes(item) ? `Up to ${MAX_PINNED_TOOLS} pages` : undefined} onClick={() => save(() => onTogglePin(item))}><ClusterIcon name={pinnedToolIcon(item)} /><span>{screenLabel(item)}</span></ClusterButton>)}
      {failed ? <p role="alert">That didn't save. Try again.</p> : null}
    </div> : null}
  </>;
}
