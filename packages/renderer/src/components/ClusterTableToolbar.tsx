import { type KeyboardEventHandler, type ReactNode, type Ref } from "react";
import { ClusterActionGroup } from "./ClusterButton";
import { ClusterFilterBar } from "./ClusterFilterBar";
import { ClusterToolbar } from "./ClusterToolbar";
import { ClusterSearchField } from "./ClusterSearchField";

export type ClusterTableToolbarProps = {
  query: string;
  onQueryChange: (value: string) => void;
  placeholder: string;
  countLabel?: string;
  filters?: ReactNode;
  actions?: ReactNode;
  className?: string;
  inputRef?: Ref<HTMLInputElement>;
  onSearchKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  searchLabel?: string;
  shortcut?: string;
  label?: string;
};

export function ClusterTableToolbar({
  query,
  onQueryChange,
  placeholder,
  countLabel,
  filters,
  actions,
  className = "",
  inputRef,
  onSearchKeyDown,
  searchLabel = "Search",
  shortcut,
  label = "Table controls",
}: ClusterTableToolbarProps) {
  return (
    <ClusterToolbar label={label} role="search" className={`cluster-data-toolbar-v289 cluster-table-toolbar-v537 cluster-toolbar-v391 ${className}`.trim()}>
      <label className="cluster-data-search-v289">
        <span className="sr-only-v204">{searchLabel}</span>
        <ClusterSearchField
          ref={inputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onClear={() => onQueryChange("")}
          trailing={!query && shortcut ? <kbd className="cluster-data-shortcut-v495" aria-hidden="true">{shortcut}</kbd> : null}
          onKeyDown={(event) => {
            onSearchKeyDown?.(event);
            if (!event.defaultPrevented && event.key === "Escape" && query) {
              event.preventDefault();
              event.stopPropagation();
              onQueryChange("");
            }
          }}
          placeholder={placeholder}
          aria-label={searchLabel}
          autoComplete="off"
          spellCheck={false} />
      </label>
      {filters ? <ClusterFilterBar label={`${label} filters`}>{filters}</ClusterFilterBar> : null}
      <output className="cluster-data-count-v289" aria-live="polite" hidden={!countLabel}>{countLabel}</output>
      {actions ? <ClusterActionGroup label={`${label} actions`} className="cluster-data-actions-v289">{actions}</ClusterActionGroup> : null}
    </ClusterToolbar>
  );
}
