import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { screenLabel, type AppScreen } from "../../core/navigation";
import { TaskbarAction } from "./ShellPrimitives";
import { MAX_PINNED_TOOLS, isPinnableScreen, pinnedToolIcon } from "./pinned-tools";

/* Pinned pages sit on the taskbar in Alt+1–9 order. The pin menu pins or
   unpins the current page and any other page the user can open. */
export function TaskbarPinnedTools({ pinned, available, screen, onOpen, onTogglePin }: { pinned: AppScreen[]; available: AppScreen[]; screen: AppScreen; onOpen: (screen: AppScreen) => void; onTogglePin: (screen: AppScreen) => void | Promise<void> }) {
  const full = pinned.length >= MAX_PINNED_TOOLS;
  const currentPinnable = isPinnableScreen(screen) && available.includes(screen);
  const currentPinned = pinned.includes(screen);
  const items: ClusterActionMenuItem[] = [];
  if (currentPinnable) {
    items.push({
      id: `current:${screen}`,
      label: currentPinned ? `Unpin ${screenLabel(screen)}` : `Pin ${screenLabel(screen)}`,
      icon: "pin",
      disabled: !currentPinned && full,
      description: !currentPinned && full ? `Up to ${MAX_PINNED_TOOLS} pages` : undefined,
      onSelect: () => onTogglePin(screen),
    });
  }
  available.filter((item) => item !== screen).forEach((item, index) => {
    const isPinned = pinned.includes(item);
    items.push({
      id: item,
      label: screenLabel(item),
      icon: isPinned ? "check" : pinnedToolIcon(item),
      disabled: !isPinned && full,
      description: isPinned ? "Unpin" : full ? `Up to ${MAX_PINNED_TOOLS} pages` : "Pin to taskbar",
      separatorBefore: index === 0 && currentPinnable,
      onSelect: () => onTogglePin(item),
    });
  });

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
    {items.length ? <ClusterActionMenu label="Pin pages to the taskbar" icon="pin" iconOnly align="start" className="cl-tb-pins__menu" items={items} /> : null}
  </div>;
}
