import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { createHttpError } from "../../core/http-errors.js";
import { sendPrivateRevalidated } from "../../core/http-cache.js";
import { readLocks } from "./git-http-routes.js";
import { createRepositoryEditor, type EditTarget } from "./repository-editor.js";
import { createRepositoryReader } from "./repository-reader.js";
import { projectSourceContext, queueSync, type SourceControlDependencies } from "./source-control-routes.js";

/* Files, history, branches and tags of a project's repository, changes made to
   it from the web, and comments on the lines of a review. */

const ref = z.string().trim().min(1).max(200), file = z.string().max(4096);
/** Shown in the page. Anything else downloads, so a repository can't run a page of its own here. */
const INLINE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg" };

function wildcard(value: string, pattern: string) {
  return new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replace(/\*/g, ".*")}$`, "i").test(value);
}
const list = (value: unknown): string[] => { try { const rows = JSON.parse(String(value || "[]")); return Array.isArray(rows) ? rows.map(String) : []; } catch { return []; } };
const personName = (user: any) => String(user?.preferredName || user?.displayName || user?.username || "Cluster User");

export function registerRepositoryRoutes(deps: SourceControlDependencies) {
  const reader = createRepositoryReader(deps.gitRuntime), editor = createRepositoryEditor(deps.gitRuntime, reader);
  const at = (suffix: string) => `/api/projects/:projectId/source-control/${suffix}`;

  async function context(request: FastifyRequest, reply: FastifyReply, minimum: "view" | "contribute" | "manage") {
    const { projectId } = z.object({ projectId: z.string().min(1).max(200) }).parse(request.params);
    const found = await projectSourceContext(deps, request, reply, projectId, minimum);
    if (!found) return null;
    if (!found.binding) throw createHttpError("PROJECT_SOURCE_NOT_LINKED", "Link a repository to this project first.", 409);
    const repository = found.binding.repository, user = await deps.getCurrentUser(request);
    const repositoryPath = await deps.sourceControl.managedRepositoryPath(repository);
    const status = await deps.gitRuntime.status(repository.id, repositoryPath);
    if (status.mirrorState === "unavailable") throw createHttpError("SOURCE_GIT_UNAVAILABLE", "Git isn't available on this server.", 409);
    if (status.mirrorState !== "ready") throw createHttpError("SOURCE_MIRROR_NOT_READY", "Sync the repository first.", 409);
    const defaultBranch: string = found.binding.defaultBranch || repository.defaultBranch || "main", policy = found.binding.branchPolicy;
    const isProtected = (branch: string) => branch === defaultBranch || list(policy?.protectedPatterns).some((pattern) => wildcard(branch, pattern));
    return { project: found.project, repository, user, dir: deps.gitRuntime.repositoryPath(repository.id, repositoryPath), repositoryPath, defaultBranch, policy, isProtected, hosted: repository.hostingMode === "cluster" };
  }
  type Context = NonNullable<Awaited<ReturnType<typeof context>>>;

  async function target(found: Context): Promise<EditTarget> {
    const { repository } = found;
    if (!found.hosted && !repository.connection) throw createHttpError("SOURCE_ADAPTER_UNAVAILABLE", "Connect this repository's host before changing it from here.", 409);
    return { dir: found.dir, repositoryId: repository.id, repositoryPath: found.repositoryPath, remoteUrl: found.hosted ? null : String(repository.cloneUrl || repository.remoteUrl || ""), token: repository.connection ? await deps.sourceProvider.tokenFor(repository.connection) : null, providerId: repository.connection?.providerId || null };
  }
  const author = (user: any) => ({ name: personName(user), email: user?.email || null });

  /** Record what happened and bring the rest of Cluster up to date with it. */
  async function changed(found: Context, type: string, title: string, message: string, metadata: Record<string, unknown> = {}) {
    await deps.logActivity({ userId: found.user?.id || null, projectId: found.project.id, type, entityType: "source_repository", entityId: found.repository.id, title, message, metadata: { repositoryId: found.repository.id, ...metadata } });
    await queueSync(deps, found.repository.id, found.project.workspaceId, found.user?.id || null).catch((error) => deps.app.log.warn({ error: error instanceof Error ? error.message : String(error) }, "repository sync after a web change failed to queue"));
  }

  /* ---------- looking ---------- */
  deps.app.get(at("refs"), async (request, reply) => {
    const found = await context(request, reply, "view");
    if (!found) return;
    const refs = await reader.refs(found.dir, found.defaultBranch);
    return sendPrivateRevalidated(request, reply, { ok: true, ...refs, branches: refs.branches.map((branch) => ({ ...branch, protected: found.isProtected(branch.name) })) });
  });

  deps.app.get(at("tree"), async (request, reply) => {
    const query = z.object({ ref, path: file.default("") }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    return sendPrivateRevalidated(request, reply, { ok: true, ...await reader.tree(found.dir, query.ref, query.path) });
  });

  deps.app.get(at("file"), async (request, reply) => {
    const query = z.object({ ref, path: file.min(1) }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    return sendPrivateRevalidated(request, reply, { ok: true, ...await reader.file(found.dir, query.ref, query.path) });
  });

  deps.app.get(at("raw"), async (request, reply) => {
    const query = z.object({ ref, path: file.min(1), download: z.string().optional() }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    const source = await reader.open(found.dir, query.ref, query.path), name = path.posix.basename(query.path);
    const type = INLINE[name.split(".").pop()!.toLowerCase()], inline = Boolean(type) && !query.download;
    return reply.header("Content-Type", type || "application/octet-stream").header("Content-Length", String(source.size)).header("X-Content-Type-Options", "nosniff").header("Content-Security-Policy", "sandbox; default-src 'none'")
      .header("Cache-Control", "private, no-cache").header("Content-Disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`).send(source.stream());
  });

  deps.app.get(at("thumbnail"), async (request, reply) => {
    const query = z.object({ ref, path: file.min(1) }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    const image = await reader.thumbnail(found.dir, query.ref, query.path);
    if (!image) return reply.code(404).send({ ok: false, code: "SOURCE_NO_THUMBNAIL", error: "Unreal didn't save a picture in this asset." });
    return reply.header("Content-Type", image.type).header("X-Content-Type-Options", "nosniff").header("Cache-Control", "private, max-age=3600").send(image.data);
  });

  deps.app.get(at("log"), async (request, reply) => {
    const query = z.object({ ref: ref.optional(), path: file.optional(), search: z.string().trim().max(200).optional(), skip: z.coerce.number().int().min(0).max(1_000_000).default(0), limit: z.coerce.number().int().min(1).max(100).default(50) }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    return sendPrivateRevalidated(request, reply, { ok: true, ...await reader.log(found.dir, query) });
  });

  deps.app.get(at("revisions/:revision"), async (request, reply) => {
    const { revision } = z.object({ revision: ref }).parse(request.params);
    const found = await context(request, reply, "view");
    if (!found) return;
    const result = await reader.commit(found.dir, revision);
    const row = await deps.prisma.sourceCommit.findFirst({ where: { repositoryId: found.repository.id, revision: result.commit.revision }, select: { id: true, webUrl: true } });
    return sendPrivateRevalidated(request, reply, { ok: true, ...result, id: row?.id || null, webUrl: row?.webUrl || null });
  });

  deps.app.get(at("compare"), async (request, reply) => {
    const query = z.object({ base: ref, head: ref }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    return sendPrivateRevalidated(request, reply, { ok: true, ...await reader.compare(found.dir, query.base, query.head) });
  });

  deps.app.get(at("diff"), async (request, reply) => {
    const query = z.object({ base: ref, head: ref, path: file.min(1), previousPath: file.optional(), context: z.coerce.number().int().min(0).max(200).optional() }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    return sendPrivateRevalidated(request, reply, { ok: true, ...await reader.fileDiff(found.dir, query) });
  });

  /* ---------- branches and tags ---------- */
  const named = z.object({ name: ref });
  deps.app.post(at("branches"), async (request, reply) => {
    const body = z.object({ name: ref, from: ref }).parse(request.body || {});
    const found = await context(request, reply, "contribute");
    if (!found) return;
    const branch = await editor.createBranch(await target(found), body);
    await changed(found, "source_branch_created", "Branch created", branch.name, { branchName: branch.name });
    return reply.code(201).send({ ok: true, branch });
  });

  async function requireLoose(found: Context, name: string, verb: string) {
    if (found.isProtected(name)) throw createHttpError("SOURCE_PROTECTED_BRANCH", `${name} is protected, so it can't be ${verb}.`, 409);
    const review = await deps.prisma.sourceReview.findFirst({ where: { repositoryId: found.repository.id, status: "open", OR: [{ sourceBranch: name }, { targetBranch: name }] }, select: { title: true } });
    if (review) throw createHttpError("SOURCE_BRANCH_IN_REVIEW", `"${review.title}" is still reviewing ${name}. Merge or close it first.`, 409);
  }
  deps.app.patch(at("branches"), async (request, reply) => {
    const body = z.object({ name: ref, newName: ref }).parse(request.body || {});
    const found = await context(request, reply, "contribute");
    if (!found) return;
    await requireLoose(found, body.name, "renamed");
    const branch = await editor.renameBranch(await target(found), body);
    await changed(found, "source_branch_renamed", "Branch renamed", `${body.name} → ${branch.name}`);
    return { ok: true, branch };
  });

  deps.app.delete(at("branches"), async (request, reply) => {
    const query = named.parse(request.query);
    const found = await context(request, reply, "contribute");
    if (!found) return;
    await requireLoose(found, query.name, "deleted");
    const branch = await editor.deleteBranch(await target(found), query);
    await changed(found, "source_branch_deleted", "Branch deleted", branch.name, { revision: branch.revision });
    return { ok: true, branch };
  });

  deps.app.post(at("branches/default"), async (request, reply) => {
    const body = named.parse(request.body || {});
    const found = await context(request, reply, "manage");
    if (!found) return;
    if (!found.hosted) throw createHttpError("SOURCE_DEFAULT_REMOTE", "Change the default branch where the repository is hosted.", 409);
    const branch = await editor.setDefault(await target(found), body);
    await deps.prisma.sourceRepository.update({ where: { id: found.repository.id }, data: { defaultBranch: branch.name, headRevision: branch.revision } });
    await deps.prisma.projectSourceBinding.updateMany({ where: { repositoryId: found.repository.id }, data: { defaultBranch: branch.name } });
    await changed(found, "source_default_branch_changed", "Default branch changed", branch.name);
    return { ok: true, branch };
  });

  deps.app.post(at("tags"), async (request, reply) => {
    const body = z.object({ name: ref, at: ref, message: z.string().trim().max(8_000).optional() }).parse(request.body || {});
    const found = await context(request, reply, "contribute");
    if (!found) return;
    const tag = await editor.createTag(await target(found), { ...body, author: author(found.user) });
    await changed(found, "source_tag_created", "Tag added", tag.name, { revision: tag.revision });
    return reply.code(201).send({ ok: true, tag });
  });

  deps.app.delete(at("tags"), async (request, reply) => {
    const query = named.parse(request.query);
    const found = await context(request, reply, "manage");
    if (!found) return;
    await editor.deleteTag(await target(found), query);
    await changed(found, "source_tag_deleted", "Tag deleted", query.name);
    return { ok: true };
  });

  /* ---------- undoing ---------- */
  const undo = z.object({ revision: ref, branch: ref, path: file.min(1).optional() });
  deps.app.post(at("undo"), async (request, reply) => {
    const body = undo.parse(request.body || {});
    const found = await context(request, reply, "contribute");
    if (!found) return;
    const locks = found.hosted ? await readLocks(found.dir) : [];
    // A file someone has checked out is theirs until they let go of it.
    const blocked = (paths: string[]) => {
      const lock = locks.find((row) => row.ownerId !== found.user?.id && paths.includes(row.path));
      if (lock) throw createHttpError("SOURCE_FILE_LOCKED", `${lock.ownerName} has ${path.posix.basename(lock.path)} locked.`, 409);
    };
    // Protected branches only change through a review, so the change waits on a branch of its own.
    const direct = !found.isProtected(body.branch) && found.policy?.allowDirectPush !== false;
    const input = { revision: body.revision, branch: body.branch, direct, author: author(found.user), blocked };
    const result = body.path ? await editor.restoreFile(await target(found), { ...input, path: body.path }) : await editor.revert(await target(found), input);
    await changed(found, body.path ? "source_file_restored" : "source_commit_reverted", body.path ? "File restored" : "Commit undone", body.path || body.revision.slice(0, 8), { branchName: result.branch, revision: result.revision });
    return reply.code(201).send({ ok: true, ...result });
  });

  /* ---------- space ---------- */
  deps.app.get(at("usage"), async (request, reply) => {
    const query = z.object({ fresh: z.string().optional() }).parse(request.query);
    const found = await context(request, reply, "view");
    if (!found) return;
    return { ok: true, hosted: found.hosted, ...await reader.usage(found.dir, found.defaultBranch, Boolean(query.fresh)), tidy: editor.tidyState(found.dir) };
  });
  deps.app.post(at("usage/tidy"), async (request, reply) => {
    const found = await context(request, reply, "manage");
    if (!found) return;
    return reply.code(202).send({ ok: true, tidy: editor.tidy(await target(found)) });
  });

  /* ---------- comments on lines ---------- */
  async function review(request: FastifyRequest, reply: FastifyReply, minimum: "view" | "contribute") {
    const { projectId, reviewId } = z.object({ projectId: z.string().min(1).max(200), reviewId: z.string().min(1).max(200) }).parse(request.params);
    if (!(await projectSourceContext(deps, request, reply, projectId, minimum))) return null;
    const row = await deps.prisma.sourceReview.findFirst({ where: { id: reviewId, projectId } });
    if (!row) throw createHttpError("SOURCE_REVIEW_NOT_FOUND", "Source review not found.", 404);
    return { row, user: await deps.getCurrentUser(request) };
  }
  async function comments(reviewId: string) {
    const rows = await deps.prisma.sourceReviewComment.findMany({ where: { reviewId }, orderBy: { createdAt: "asc" }, take: 1_000 });
    const people = await deps.prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.userId))] } }, select: { id: true, username: true, displayName: true, preferredName: true } });
    const names = new Map(people.map((person: any) => [person.id, personName(person)]));
    return rows.map((row: any) => ({ id: row.id, threadId: row.threadId, userId: row.userId, author: names.get(row.userId) || "Someone", path: row.path, side: row.side, line: row.line, lineText: row.lineText, revision: row.revision, body: row.body, resolvedAt: row.resolvedAt, createdAt: row.createdAt, edited: row.updatedAt.getTime() - row.createdAt.getTime() > 2_000 && !row.resolvedAt }));
  }

  deps.app.get(at("reviews/:reviewId/comments"), async (request, reply) => {
    const found = await review(request, reply, "view");
    if (!found) return;
    return sendPrivateRevalidated(request, reply, { ok: true, comments: await comments(found.row.id) });
  });

  deps.app.post(at("reviews/:reviewId/comments"), async (request, reply) => {
    const body = z.object({ body: z.string().trim().min(1).max(8_000), threadId: z.string().max(200).optional(), path: file.min(1).optional(), side: z.enum(["old", "new"]).default("new"), line: z.number().int().min(1).max(10_000_000).optional(), lineText: z.string().max(2_000).default(""), revision: ref.optional() }).parse(request.body || {});
    const found = await review(request, reply, "contribute");
    if (!found) return;
    if (!found.user) throw createHttpError("AUTH_REQUIRED", "Sign in to comment.", 401);
    const thread = body.threadId ? await deps.prisma.sourceReviewComment.findFirst({ where: { id: body.threadId, reviewId: found.row.id, threadId: null } }) : null;
    if (body.threadId && !thread) throw createHttpError("SOURCE_COMMENT_NOT_FOUND", "That comment is gone.", 404);
    const place = thread || (body.path && body.line ? { path: body.path, side: body.side, line: body.line, lineText: body.lineText, revision: body.revision || found.row.sourceRevision } : null);
    if (!place) throw createHttpError("SOURCE_COMMENT_PLACE", "Choose the line to comment on.", 400);
    const row = await deps.prisma.sourceReviewComment.create({ data: { reviewId: found.row.id, userId: found.user.id, threadId: thread?.id || null, path: place.path, side: place.side, line: place.line, lineText: place.lineText, revision: place.revision, body: body.body } });
    if (thread?.resolvedAt) await deps.prisma.sourceReviewComment.update({ where: { id: thread.id }, data: { resolvedAt: null, resolvedById: null } });
    const earlier = thread ? await deps.prisma.sourceReviewComment.findMany({ where: { OR: [{ id: thread.id }, { threadId: thread.id }] }, select: { userId: true } }) : [];
    const userIds = [...new Set([found.row.createdById, ...earlier.map((item: any) => item.userId)])].filter((id) => id && id !== found.user.id);
    await deps.logActivity({ userId: found.user.id, projectId: found.row.projectId, type: "source_review_commented", entityType: "source_review", entityId: found.row.id, title: thread ? "Reply on a review" : "Comment on a review", message: `${path.posix.basename(place.path)}:${place.line} · ${body.body.slice(0, 300)}`, metadata: { repositoryId: found.row.repositoryId, reviewId: found.row.id, userIds, notifyInbox: userIds.length > 0, notificationSignal: "comment" } });
    return reply.code(201).send({ ok: true, id: row.id, comments: await comments(found.row.id) });
  });

  deps.app.patch(at("reviews/:reviewId/comments/:commentId"), async (request, reply) => {
    const { commentId } = z.object({ commentId: z.string().min(1).max(200) }).parse(request.params);
    const body = z.object({ body: z.string().trim().min(1).max(8_000).optional(), resolved: z.boolean().optional() }).parse(request.body || {});
    const found = await review(request, reply, "contribute");
    if (!found) return;
    const row = await deps.prisma.sourceReviewComment.findFirst({ where: { id: commentId, reviewId: found.row.id } });
    if (!row) throw createHttpError("SOURCE_COMMENT_NOT_FOUND", "That comment is gone.", 404);
    if (body.body !== undefined && row.userId !== found.user?.id) throw createHttpError("SOURCE_COMMENT_NOT_YOURS", "Only its author can edit a comment.", 403);
    if (body.resolved !== undefined && row.threadId) throw createHttpError("SOURCE_COMMENT_REPLY", "Resolve the first comment instead.", 400);
    await deps.prisma.sourceReviewComment.update({ where: { id: row.id }, data: { ...(body.body !== undefined ? { body: body.body } : {}), ...(body.resolved !== undefined ? { resolvedAt: body.resolved ? new Date() : null, resolvedById: body.resolved ? found.user?.id || null : null } : {}) } });
    return { ok: true, comments: await comments(found.row.id) };
  });

  deps.app.delete(at("reviews/:reviewId/comments/:commentId"), async (request, reply) => {
    const { commentId } = z.object({ commentId: z.string().min(1).max(200) }).parse(request.params);
    const found = await review(request, reply, "contribute");
    if (!found) return;
    const removed = await deps.prisma.sourceReviewComment.deleteMany({ where: { id: commentId, reviewId: found.row.id, userId: found.user?.id || "" } });
    if (!removed.count) throw createHttpError("SOURCE_COMMENT_NOT_YOURS", "Only its author can delete a comment.", 403);
    return { ok: true, comments: await comments(found.row.id) };
  });
}
