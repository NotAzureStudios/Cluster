import { useEffect, useState } from "react";
import { queryApi } from "../../core/api";

/** Clone URL for a Cluster-hosted repository, or null until known. */
export function useGitCloneUrl(repository: { slug?: string | null; id: string; hostingMode?: string | null; connection?: unknown } | null | undefined) {
  const [base, setBase] = useState<string | null>(null);
  const hosted = Boolean(repository && !repository.connection && (repository.hostingMode ?? "cluster") === "cluster");
  useEffect(() => {
    if (!hosted) return;
    let live = true;
    void queryApi<{ baseUrl: string }>("/api/source-control/git-access", { staleMs: 60_000, tags: ["git-access"] }).then((result) => { if (live) setBase(result.baseUrl); }).catch(() => undefined);
    return () => { live = false; };
  }, [hosted]);
  return hosted && base && repository ? `${base}/${repository.slug || repository.id}.git` : null;
}
