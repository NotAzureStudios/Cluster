/** The project's own Library folder, made if it has none. */
export async function projectRootFolder(prisma: any, project: { id: string; name: string; libraryFolderId?: string | null }): Promise<string> {
  const known = project.libraryFolderId ? await prisma.libraryItem.findFirst({ where: { id: project.libraryFolderId, deletedAt: null }, select: { id: true } }) : null;
  if (known) return known.id;
  const members = await prisma.projectMembership.findMany({ where: { projectId: project.id, status: "active" }, select: { userId: true, isLead: true } });
  const folder = await prisma.libraryItem.create({ data: { projectId: project.id, title: `${project.name} Library`, body: "", type: "folder", status: "active", tags: JSON.stringify(["project-library", "folder"]), pinned: true, source: "project-folder" } });
  await prisma.project.update({ where: { id: project.id }, data: { libraryFolderId: folder.id } });
  await prisma.folderPermission.createMany({ data: members.map((member: any) => ({ folderId: folder.id, userId: member.userId, access: member.isLead ? "manage" : "edit" })), skipDuplicates: true });
  return folder.id;
}

/** A named folder inside the project's, made on first use. */
export async function projectFolder(prisma: any, project: { id: string; name: string; libraryFolderId?: string | null }, title: string): Promise<string> {
  const parentId = await projectRootFolder(prisma, project);
  const found = await prisma.libraryItem.findFirst({ where: { parentId, type: "folder", title: { equals: title, mode: "insensitive" }, deletedAt: null, status: { notIn: ["archived", "trashed"] } }, select: { id: true } });
  return found?.id || (await prisma.libraryItem.create({ data: { projectId: project.id, parentId, title, body: "", type: "folder", status: "active" } })).id;
}
