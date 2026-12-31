export type TicketViewerScope = { manager: boolean; userId: string; teamIds: string[]; departmentIds: string[] };

/** Who a ticket is for, for one that's already loaded: whoever has it, its team or department, or everyone while nobody does. */
export function canSeeTicket(scope: TicketViewerScope, row: { assigneeUserId?: string | null; teamId?: string | null; departmentId?: string | null }) {
  if (scope.manager) return true;
  return row.assigneeUserId === scope.userId
    || Boolean(row.teamId && scope.teamIds.includes(String(row.teamId)))
    || Boolean(row.departmentId && scope.departmentIds.includes(String(row.departmentId)))
    || (!row.assigneeUserId && !row.teamId && !row.departmentId);
}
