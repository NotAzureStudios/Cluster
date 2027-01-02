import { api } from "../../core/api";

type Operation = { id: string; status: string; lastError?: string | null; result?: { projectId?: string } | null };
/** Make a project the usual way and wait for it: its board, folders and steps come from its type. */
export async function createProject(request: { leadId: string } & Record<string, unknown>) {
  let { operation } = await api<{ operation: Operation }>("/api/projects/provision", { method: "POST", body: JSON.stringify({ memberIds: [request.leadId], ...request, provisioningKey: crypto.randomUUID() }) });
  for (let poll = 0; poll < 200 && !["succeeded", "failed", "dead-letter", "cancelled"].includes(operation.status); poll += 1) {
    await new Promise((resolve) => window.setTimeout(resolve, poll < 6 ? 500 : 1_200));
    operation = (await api<{ operation: Operation }>(`/api/projects/provision/${operation.id}`)).operation;
  }
  if (!operation.result?.projectId) throw new Error(operation.lastError || "The project couldn't be made. Try again.");
  return operation.result.projectId;
}
