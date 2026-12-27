import { useEffect, useState } from "react";
import { parseMediaQuery, setMediaQueryFilter, type MediaQueryKey } from "@cluster/shared";
import { queryApi } from "../../core/api";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { LibraryTagFilterChips } from "./LibraryTags";

type Facet = { value: string; count: number };
type MediaFacets = { ok: true; years: Facet[]; places: Facet[]; cameras: Facet[]; tags: Facet[] };

const TAKEN = [["today", "Today"], ["thisweek", "This week"], ["thismonth", "This month"], ["lastmonth", "Last month"]].map(([value, label]) => ({ value, label }));
const TIMES = [["morning", "Morning"], ["afternoon", "Afternoon"], ["evening", "Evening"], ["night", "Night"]].map(([value, label]) => ({ value, label }));
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Filters for pictures and videos. Each one writes its filter into the search
 * (taken:2026, place:"Paris, France"), so the search box always says exactly what's
 * shown, and saved views and smart collections keep it.
 */
export function LibraryMediaFilters({ query, onQuery, projectId }: { query: string; onQuery: (query: string) => void; projectId?: string | null }) {
  const [facets, setFacets] = useState<MediaFacets | null>(null);
  useEffect(() => {
    let live = true;
    void queryApi<MediaFacets>(`/api/library/media-facets${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`, { staleMs: 60_000, maxAgeMs: 10 * 60_000, tags: ["library"] })
      .then((result) => { if (live) setFacets(result); }).catch(() => undefined);
    return () => { live = false; };
  }, [projectId]);
  if (!facets || !(facets.years.length || facets.places.length || facets.cameras.length || facets.tags.length)) return null;

  const { filters } = parseMediaQuery(query);
  const current = (key: MediaQueryKey) => filters[key]?.[0] || "";
  const set = (key: MediaQueryKey) => (value: string) => onQuery(setMediaQueryFilter(query, key, value));
  // A filter typed by hand still shows as the chosen one.
  const options = (key: MediaQueryKey, all: string, list: Array<{ value: string; label: string }>) => {
    const value = current(key);
    return [{ value: "", label: all }, ...list, ...(value && !list.some((option) => option.value === value) ? [{ value, label: value }] : [])];
  };
  // The town is enough to find it again, and keeps the search box readable.
  const places = [...new Map(facets.places.map(({ value, count }) => [value.split(",")[0], { value: value.split(",")[0], label: `${value} (${count})` }])).values()];
  const counted = (list: Facet[]) => list.map(({ value, count }) => ({ value, label: `${value} (${count})` }));
  const taken = current("taken");
  const [from, to] = taken.includes("..") ? taken.split("..") : [taken, taken];
  const range = (start: string, end: string) => set("taken")(start || end ? `${start}..${end}` : "");

  return <>
    {facets.years.length ? <>
      <ClusterSelect value={taken} onChange={set("taken")} ariaLabel="Filter by when it was taken" options={options("taken", "Taken any time", [...TAKEN, ...counted(facets.years)])} />
      <ClusterInput type="date" value={DAY.test(from) ? from : ""} onChange={(event) => range(event.target.value, DAY.test(to) ? to : "")} aria-label="Taken from" title="Taken from" />
      <ClusterInput type="date" value={DAY.test(to) ? to : ""} onChange={(event) => range(DAY.test(from) ? from : "", event.target.value)} aria-label="Taken until" title="Taken until" />
      <ClusterSelect value={current("time")} onChange={set("time")} ariaLabel="Filter by time of day" options={options("time", "Any time of day", TIMES)} />
    </> : null}
    {facets.places.length ? <ClusterSelect value={current("place")} onChange={set("place")} ariaLabel="Filter by place" options={options("place", "Any place", places)} /> : null}
    {facets.cameras.length ? <ClusterSelect value={current("camera")} onChange={set("camera")} ariaLabel="Filter by camera" options={options("camera", "Any camera", counted(facets.cameras))} /> : null}
    {facets.tags.length ? <div className="library-tag-shortcuts-v14" aria-label="What pictures show"><span>Shows</span><LibraryTagFilterChips tags={facets.tags.map(({ value, count }) => [value, count])} active={current("tag")} onPick={(tag) => set("tag")(current("tag") === tag ? "" : tag)} /></div> : null}
  </>;
}
