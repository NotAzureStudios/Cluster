import { useMemo } from "react";
import { api, queryApi } from "../../core/api";
import { API_URL } from "../../core/api/config";
import type { ClusterOperation } from "@cluster/shared";

export type SourceCommitRow = { revision: string; shortRevision: string; parents: string[]; authorName: string | null; authorEmail: string | null; authoredAt: string | null; committedAt: string | null; message: string };
export type SourceBranchRow = { name: string; revision: string; date: string | null; author: string | null; subject: string; isDefault: boolean; protected: boolean; merged: boolean; ahead: number | null; behind: number | null };
export type SourceTagRow = { name: string; revision: string; date: string | null; author: string | null; subject: string };
export type SourceRefs = { defaultBranch: string; branches: SourceBranchRow[]; tags: SourceTagRow[] };
export type SourceEntry = { name: string; path: string; type: "folder" | "file" | "link" | "submodule"; size: number | null; lfs: boolean; last: { revision: string; message: string; authorName: string; committedAt: string } | null };
export type SourceFile = { revision: string; path: string; size: number; lfs: boolean; stored: boolean; binary: boolean; text: string | null; tooLarge: boolean; last: SourceCommitRow | null };
export type SourceChangedFile = { path: string; previousPath: string | null; changeType: string; additions: number | null; deletions: number | null; binary: boolean };
export type SourceChangeSet = { total: number; additions: number; deletions: number; files: SourceChangedFile[] };
export type SourceCommitDetail = SourceChangeSet & { id: string | null; webUrl: string | null; commit: SourceCommitRow; base: string };
export type SourceComparison = SourceChangeSet & { baseRevision: string; headRevision: string; mergeBase: string; ahead: number; behind: number; commits: SourceCommitRow[]; conflicts: string[] };
type DiffSide = { path: string; size: number; lfs: boolean; stored: boolean } | null;
export type SourceFileDiff = { path: string; base: string; head: string; before: DiffSide; after: DiffSide; binary: boolean; patch: string; truncated: boolean };
export type SourceLock = { id: string; path: string; lockedAt: string; owner: string; mine: boolean; canRelease: boolean };
export type SourceLineComment = { id: string; threadId: string | null; userId: string; author: string; path: string; side: "old" | "new"; line: number; lineText: string; revision: string; body: string; resolvedAt: string | null; createdAt: string; edited: boolean };
export type SourceUsage = { hosted: boolean; gitBytes: number; lfsBytes: number; lfsFiles: number; oldVersionBytes: number; files: number; largest: Array<{ path: string; size: number; lfs: boolean }>; types: Array<{ type: string; bytes: number; files: number }>; measuredAt: string; tidy: { running: boolean; finishedAt: string | null; error: string | null } };
export type SourceUndoResult = { branch: string; revision: string; created: boolean };

export type SourceReview = {
  id: string; title: string; description?: string | null; sourceBranch: string; targetBranch: string; sourceRevision: string; targetRevision: string;
  status: string; eligibilityState: string; eligibilityMessage?: string | null; createdById?: string | null; createdAt?: string;
  changeSummary?: { commits?: number; files?: number; additions?: number; deletions?: number; approvals?: number; requiredApprovals?: number };
  linkedWork?: Array<{ targetType: string; targetId: string; linkRole?: string }>;
  decisions?: Array<{ id: string; userId: string; decision: string; comment?: string | null; updatedAt: string }>;
  reviewerIds?: string[]; reviewerTeamIds?: string[]; mergedRevision?: string | null; mergedAt?: string | null; closedAt?: string | null; updatedAt: string;
};
export type SourcePolicy = { protectedPatterns: string[]; branchPrefixes: string[]; allowDirectPush: boolean; requireLinkedWorkItem: boolean; requiredApprovals: number; requireQa: boolean; requireBuild: boolean };
export type SourceOperation = ClusterOperation & { payload?: { sourceControl?: { operationType: string } } };
export type VersionSuggestion = { configured: boolean; latest?: { label: string } | null; suggestion?: { label: string; bump: string; hasChanges: boolean; commitCount: number; rationale: string[] } | null };
export type SourceRepository = {
  id: string; name: string; slug?: string | null; remoteUrl?: string | null; defaultBranch: string; headRevision?: string | null; syncState?: string | null; lastSyncedAt?: string | null;
  healthMessage?: string | null; hostingMode?: string | null; connection?: { id: string; displayName: string; providerId: string; status: string } | null;
};
export type SourceControlPayload = {
  binding: { id: string; repositoryId: string; defaultBranch?: string | null } | null; repository: SourceRepository | null;
  repositories?: Array<{ id: string; name: string; isPrimary: boolean }>;
  runtime?: { runtime: { available: boolean; message?: string }; mirrorState: "ready" | "missing" | "unavailable" } | null;
  commits: Array<{ id: string; revision: string }>; operations: SourceOperation[]; policy?: SourcePolicy | null; versionSuggestion?: VersionSuggestion | null; reviews?: SourceReview[];
};

export type SourceApi = ReturnType<typeof useSourceApi>;
type Query = Record<string, string | number | null | undefined>;

/** Requests about one repository of a project. */
export function useSourceApi(projectId: string, repositoryId: string) {
  return useMemo(() => {
    const url = (suffix: string, query: Query = {}) => {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries({ ...query, repositoryId: repositoryId || undefined })) if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
      return `/api/projects/${encodeURIComponent(projectId)}/source-control${suffix ? `/${suffix}` : ""}${search.size ? `?${search}` : ""}`;
    };
    const tags = ["source-control", projectId];
    return {
      key: `${projectId}:${repositoryId}`,
      url,
      /** `settled` answers are pinned to revisions, so they never change. */
      get: <T,>(suffix: string, query?: Query, options: { force?: boolean; settled?: boolean } = {}) => queryApi<T>(url(suffix, query), { force: options.force, staleMs: options.settled ? 10 * 60_000 : 4_000, maxAgeMs: options.settled ? 60 * 60_000 : 5 * 60_000, tags }),
      send: <T,>(method: "POST" | "PATCH" | "PUT" | "DELETE", suffix: string, body?: unknown, query?: Query) => api<T>(url(suffix, query), { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
      raw: (path: string, ref: string, download = false) => `${API_URL}${url("raw", { path, ref, download: download ? 1 : undefined })}`,
      thumbnail: (path: string, ref: string) => `${API_URL}${url("thumbnail", { path, ref })}`,
    };
  }, [projectId, repositoryId]);
}
