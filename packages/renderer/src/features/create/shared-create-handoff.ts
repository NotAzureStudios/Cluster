import {
  SHARED_CREATE_COMPLETED_EVENT,
  type ClusterWorkSource,
  type ClusterWorkflowRelationship,
} from "@cluster/shared";
import type { QuickCreateMode, SharedCreateCompletion, SharedCreateHandoff } from "../application/application-models";
import { askForNewPacket } from "../packets/new-packet";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { bindSessionHandoff, unwrapSessionHandoff, type SessionBoundHandoff } from "../../core/session-bound-handoff";

let pendingSharedCreateHandoff: SessionBoundHandoff<SharedCreateHandoff> | null = null;

export function openSharedCreate(mode: QuickCreateMode, defaults: Omit<SharedCreateHandoff, "mode"> = {}) {
  if (mode === "packet") { openClusterWorkNavigation({ screen: "packets" }); askForNewPacket(); return; }
  const detail: SharedCreateHandoff = { mode, ...defaults };
  pendingSharedCreateHandoff = bindSessionHandoff(detail);
  window.dispatchEvent(new CustomEvent<SharedCreateHandoff>("cluster:open-shared-create", { detail }));
}

export function openContextualCreate(mode: QuickCreateMode, defaults: Omit<SharedCreateHandoff, "mode"> & { source: ClusterWorkSource }) {
  openSharedCreate(mode, { ...defaults, openOnComplete: defaults.openOnComplete ?? true });
}

export function readSharedCreateHandoff() {
  const handoff = pendingSharedCreateHandoff;
  pendingSharedCreateHandoff = null;
  return unwrapSessionHandoff(handoff);
}

export function emitSharedCreateCompleted(input: {
  mode: QuickCreateMode;
  entity: ClusterWorkSource;
  source?: ClusterWorkSource;
  relationship?: ClusterWorkflowRelationship;
}) {
  const detail: SharedCreateCompletion = input;
  window.dispatchEvent(new CustomEvent<SharedCreateCompletion>(SHARED_CREATE_COMPLETED_EVENT, { detail }));
}
