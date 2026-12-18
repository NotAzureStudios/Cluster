import { useEffect, useMemo, useState } from "react";
import { queryApi } from "../core/api";
import { PresenceAvatar, resolveAvatarUrl } from "./PresenceAvatar";

/* A person's picture wherever only their id and name are at hand: the studio's
   people list supplies it, and the first letter shows only for people without one. */

type DirectoryPerson = { id: string; avatarUrl?: string | null; personalAccentColor?: string | null };

const PEOPLE_PATH = "/api/users?summary=true&limit=1000";
let directory: Map<string, DirectoryPerson> | null = null;
let loading: Promise<Map<string, DirectoryPerson>> | null = null;

function loadDirectory() {
  loading ||= queryApi<DirectoryPerson[]>(PEOPLE_PATH, { staleMs: 30_000, maxAgeMs: 5 * 60_000, tags: ["users", "people"] })
    .then((people) => (directory = new Map(people.map((person) => [person.id, person]))))
    .catch(() => (directory = new Map()))
    .finally(() => { setTimeout(() => { loading = null; }, 30_000); });
  return loading;
}

/** Someone in the studio's people list; undefined until it loads, or for people outside it. */
export function useDirectoryPerson(userId?: string | null) {
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (!userId || directory?.has(userId)) return;
    let live = true;
    void loadDirectory().then(() => { if (live) setVersion((value) => value + 1); });
    return () => { live = false; };
  }, [userId]);
  return userId ? directory?.get(userId) : undefined;
}

export function personInitial(name: string) {
  return (name.trim()[0] || "?").toUpperCase();
}

/** Just the picture (or letter), for compact spots that draw their own frame. */
export function PersonPicture({ userId, name, imageUrl }: { userId?: string | null; name: string; imageUrl?: string | null }) {
  const person = useDirectoryPerson(imageUrl ? null : userId);
  const url = useMemo(() => resolveAvatarUrl(imageUrl || person?.avatarUrl), [imageUrl, person?.avatarUrl]);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  return url && !failed
    ? <img className="cluster-person-picture" src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
    : <>{personInitial(name)}</>;
}

/** The full avatar (presence, accent, quick profile) for someone known only by id and name. */
export function PersonAvatar({ userId, name, imageUrl, ...rest }: { userId?: string | null; name: string; imageUrl?: string | null; state?: string; title?: string; className?: string; profilePeek?: boolean }) {
  const person = useDirectoryPerson(imageUrl ? null : userId);
  return <PresenceAvatar userId={userId} imageUrl={imageUrl || person?.avatarUrl} accentColor={person?.personalAccentColor} label={name} fallback={personInitial(name)} {...rest} />;
}
