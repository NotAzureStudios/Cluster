import { useCallback, useEffect, useRef, useState } from "react";
import type { ClusterProjectModuleId, ClusterProjectReviewRule, ClusterProjectSetup, ClusterProjectStep } from "@cluster/shared";
import { api, apiErrorPresentation } from "../../../core/api";

export type ReviewRound = {
  id: string; round: number; status: "waiting" | "approved" | "changes" | "cancelled"; subjectType: string; subjectId: string | null; subjectTitle: string | null; note: string | null;
  approverIds: string[]; requestedById: string | null; createdAt: string; decidedAt: string | null; decisions: Array<{ userId: string; decision: "approved" | "changes"; note: string | null; at: string }>;
};
export type ProjectReview = ClusterProjectReviewRule & { approverIds: string[]; latest: ReviewRound | null };
export type ProjectSetupView = {
  projectId: string; type: { id: string; label: string }; canManage: boolean; canContribute: boolean;
  typeModules: ClusterProjectModuleId[]; modules: ClusterProjectModuleId[]; inUse: ClusterProjectModuleId[]; own: ClusterProjectSetup; reviewsBlock: boolean;
  steps: Array<ClusterProjectStep & { doneAt: string | null }>; current: string | null; reviews: ProjectReview[];
  series: { id: string; name: string } | null; episode: number | null; channelId: string | null; about: { id: string; name: string } | null; coverItemId: string | null;
};

/** One project's modules, steps and reviews. `run` sends a change and shows what came back. */
export function useProjectSetup(projectId: string | null | undefined, revision?: number) {
  const [setup, setSetup] = useState<ProjectSetupView | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const owner = useRef(projectId);
  owner.current = projectId;
  const load = useCallback(async () => {
    if (!projectId) return;
    try { const next = await api<ProjectSetupView>(`/api/projects/${encodeURIComponent(projectId)}/setup`); if (owner.current === projectId) setSetup(next); }
    catch (reason) { if (owner.current === projectId) setError(apiErrorPresentation(reason).message); }
  }, [projectId]);
  useEffect(() => { setSetup((current) => current?.projectId === projectId ? current : null); setError(""); void load(); }, [load, revision]);
  // Someone else approving, or a step moving, shows when you come back to the page.
  useEffect(() => { const again = () => { if (document.visibilityState === "visible") void load(); }; document.addEventListener("visibilitychange", again); return () => document.removeEventListener("visibilitychange", again); }, [load]);
  const run = useCallback(async (path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) => {
    setBusy(true); setError("");
    try { const next = await api<ProjectSetupView>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); if (owner.current === next.projectId) setSetup(next); return true; }
    catch (reason) { setError(apiErrorPresentation(reason).message); return false; }
    finally { setBusy(false); }
  }, []);
  return { setup: setup?.projectId === projectId ? setup : null, error, busy, run, load };
}
export type ProjectSetupControl = ReturnType<typeof useProjectSetup>;
