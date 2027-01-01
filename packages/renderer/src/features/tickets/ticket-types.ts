import type { ClusterIconName } from "../../components/ClusterIcon";

type Named = { id: string; name: string } | null;
export type TicketRow = {
  id: string; number: number; code: string; audience: string; kind: string; category: string | null; priority: string; title: string; status: string; statusLabel: string; tone: string; done: boolean; visibility: "public" | "held" | "private"; votes: number;
  contactName: string | null; contactCompany: string | null; lastActivityAt: string; createdAt: string; awaitingStudio: boolean; preview: string; attachments: number; cardId: string | null; conversationId: string; assignee: (NonNullable<Named> & { avatarUrl: string | null }) | null; team: Named; department: Named; project: Named;
};
type Linked = { id: string; code: string; title: string };
export type TicketDetail = TicketRow & {
  contactEmail: string | null; contactId: string | null; projectId: string | null; version: string | null; platform: string | null; fixedIn: string | null; heldReason: string | null; publicTitle: string | null; publicBody: string | null; assigneeUserId: string | null; teamId: string | null; departmentId: string | null;
  submissionId: string | null; formId: string | null; stage: string | null; hasSender: boolean; followers: number; statuses: Array<{ id: string; label: string; tone: string; done?: boolean }>; duplicateOf: Linked | null; duplicates: Linked[];
  card: { id: string; title: string; list: string; done: boolean; boardId: string; boardName: string; projectId: string } | null; history: Array<{ id: string; type: string; at: string; public: boolean; by: string | null; label?: string; to?: string | null; duplicateOf?: number }>;
  messages: Array<{ id: string; authorKind: string; note: boolean; body: string }>;
};
export const KIND_ICON: Record<string, ClusterIconName> = { bug: "warning", idea: "spark", support: "comment", contact: "mail", application: "users", request: "ticket" };
