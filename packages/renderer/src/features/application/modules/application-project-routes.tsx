import "../styles/project-delivery.css";
import "../styles/project-workspace.css";
import type { ComponentProps } from "react";
import { ProjectsPage } from "../../projects/ProjectsPage";
import { ProjectDetailPage } from "../../projects/ProjectDetailPage";
import { PROJECT_DETAIL_COMPONENTS, PROJECT_DETAIL_HELPERS } from "./application-foundation";

type ProjectDetailRouteProps = Omit<ComponentProps<typeof ProjectDetailPage>, "helpers" | "components">;

export const ProjectsRoute = ProjectsPage;

export function ProjectDetailRoute(props: ProjectDetailRouteProps) {
  return <ProjectDetailPage {...props} helpers={PROJECT_DETAIL_HELPERS} components={PROJECT_DETAIL_COMPONENTS} />;
}
