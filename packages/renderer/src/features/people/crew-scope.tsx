import { createContext, useContext, useMemo, type ReactNode } from "react";

// Inside a project, people pickers offer only the project's crew. Whoever is already
// picked stays listed so an existing assignment never vanishes from its picker.
const CrewScopeContext = createContext<ReadonlySet<string> | null>(null);

export function CrewScope({ memberIds, children }: { memberIds: readonly string[] | null; children: ReactNode }) {
  const key = memberIds ? [...memberIds].sort().join(",") : null;
  const scope = useMemo(() => (key === null ? null : new Set(key ? key.split(",") : [])), [key]);
  return <CrewScopeContext.Provider value={scope}>{children}</CrewScopeContext.Provider>;
}

export function useCrewPeople<T extends { id: string; archived?: unknown }>(people: readonly T[], picked: readonly string[] = []): T[] {
  const scope = useContext(CrewScopeContext);
  return people.filter((person) => picked.includes(person.id) || (!person.archived && (!scope || scope.has(person.id))));
}

export function useInCrewScope() {
  return useContext(CrewScopeContext) !== null;
}
