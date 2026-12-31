import type { ClusterProjectTypeDefinition } from "@cluster/shared";
import { projectFolder } from "./project-folders.js";
import { createScript } from "./story-routes.js";

/** What a type puts in a new project besides its board: folders, a whiteboard and a first script. Safe to run twice. */
export async function applyTypeStart(prisma: any, project: any, type: ClusterProjectTypeDefinition, userId?: string | null) {
  for (const title of type.starterFolders) await projectFolder(prisma, await prisma.project.findUnique({ where: { id: project.id } }), title);
  if (type.starterWhiteboard && !(await prisma.whiteboard.count({ where: { projectId: project.id } }))) await prisma.whiteboard.create({ data: { projectId: project.id, name: `${project.name} Whiteboard`, elements: "[]", canvasWidth: 1800, canvasHeight: 950 } });
  if (type.modules.includes("script") && !(await prisma.projectScript.count({ where: { projectId: project.id } }))) await createScript(prisma, await prisma.project.findUnique({ where: { id: project.id } }), { kind: "video", title: project.name, userId });
}
