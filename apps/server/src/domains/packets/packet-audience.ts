import { CLUSTER_ACCOUNT_TYPE_INFO, clusterAccountType, packetOutsideSchema } from "@cluster/shared";
import { resolveStudioAudienceUserIds, studioAudienceMatchesUser } from "../access/studio-audience.js";

const external = (user: any) => Boolean(CLUSTER_ACCOUNT_TYPE_INFO[clusterAccountType(user?.accountType)].portal);
export const readOutside = (value: unknown) => { try { return packetOutsideSchema.parse(JSON.parse(String(value || "{}"))); } catch { return { mode: "none" as const, targets: [] }; } };
const current = () => ({ status: "active", OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] });

/** Whether a packet is meant for someone. Clients and contractors only ever come in through the outside audience. */
export async function packetReaches(prisma: any, definition: { audienceJson: unknown; outsideJson: unknown }, user: any) {
  if (!external(user)) return studioAudienceMatchesUser(prisma, definition.audienceJson, user);
  const outside = readOutside(definition.outsideJson);
  if (outside.mode !== "include") return outside.mode === "all";
  if (outside.targets.some((target) => target.kind === "user" && target.id === String(user.id))) return true;
  const projects = outside.targets.filter((target) => target.kind === "project").map((target) => target.id);
  return Boolean(projects.length && await prisma.projectMembership.findFirst({ where: { userId: user.id, projectId: { in: projects }, ...current() }, select: { id: true } }));
}

/** Everyone a packet is for, in the studio and outside it. */
export async function packetReaderIds(prisma: any, definition: { audienceJson: unknown; outsideJson: unknown }): Promise<string[]> {
  const outside = readOutside(definition.outsideJson);
  const people = await prisma.user.findMany({ where: { archived: false, accountState: { notIn: ["PRIVACY_ERASED", "DISABLED", "SUSPENDED"] } }, select: { id: true, accountType: true } });
  const outsiders = new Set<string>(people.filter(external).map((user: any) => String(user.id)));
  const studio = (await resolveStudioAudienceUserIds(prisma, definition.audienceJson)).filter((id: string) => !outsiders.has(id));
  if (outside.mode === "none") return studio;
  if (outside.mode === "all") return [...studio, ...outsiders];
  const projects = outside.targets.filter((target) => target.kind === "project").map((target) => target.id);
  const members = projects.length ? await prisma.projectMembership.findMany({ where: { projectId: { in: projects }, ...current() }, select: { userId: true } }) : [];
  const named = new Set<string>([...outside.targets.filter((target) => target.kind === "user").map((target) => target.id), ...members.map((row: any) => String(row.userId))]);
  return [...studio, ...[...named].filter((id) => outsiders.has(id))];
}
