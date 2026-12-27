import { useEffect, useState } from "react";
import { queryApi } from "./api";
import { canUseTool, type PermissionUser, type ToolPermissionKey } from "./permissions";

/** The signed-in person, for shared components no page hands one to; null until it loads. */
export function useSignedInPerson() {
  const [person, setPerson] = useState<PermissionUser | null>(null);
  useEffect(() => {
    let live = true;
    void queryApi<{ user: PermissionUser | null }>("/api/me", { staleMs: 60_000 }).then((value) => { if (live) setPerson(value.user); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return person;
}

/** Whether they can open a tool; false until it's known. */
export function useToolAccess(tool: ToolPermissionKey) {
  const person = useSignedInPerson();
  return Boolean(person && canUseTool(person, tool, "view"));
}
