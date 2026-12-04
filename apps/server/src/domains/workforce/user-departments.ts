/**
 * Someone's departments: the employment's (primary) department plus any
 * others they've been added to. Access and audiences use all of them.
 */
export async function departmentIdsForUsers(db: any, userIds: string[]) {
  const ids = Array.from(new Set(userIds.filter(Boolean)));
  const out = new Map<string, string[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const [employment, extra] = await Promise.all([
    db.employment.findMany({ where: { userId: { in: ids }, active: true }, select: { userId: true, departmentId: true } }),
    db.userDepartment?.findMany ? db.userDepartment.findMany({ where: { userId: { in: ids } }, select: { userId: true, departmentId: true } }) : [],
  ]);
  for (const row of [...employment, ...extra]) {
    if (!row.departmentId) continue;
    const list = out.get(row.userId)!;
    if (!list.includes(row.departmentId)) list.push(row.departmentId);
  }
  return out;
}

/** Everyone in a department, primary or additional. */
export async function userIdsInDepartment(db: any, departmentId: string) {
  const [employment, extra] = await Promise.all([
    db.employment.findMany({ where: { departmentId, active: true }, select: { userId: true } }),
    db.userDepartment?.findMany ? db.userDepartment.findMany({ where: { departmentId }, select: { userId: true } }) : [],
  ]);
  return Array.from(new Set([...employment, ...extra].map((row: any) => String(row.userId))));
}
