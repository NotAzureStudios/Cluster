/**
 * Live events for signed-in people, carried on their notification stream:
 * chat messages and ticket changes arrive without a refresh. In process only;
 * a client that misses one catches up on its next load.
 */
type Listener = (type: string, payload: unknown) => void;

const listeners = new Map<string, Set<Listener>>();

export const liveEvents = {
  subscribe(userId: string, listener: Listener) {
    const key = String(userId);
    const set = listeners.get(key) || new Set<Listener>();
    set.add(listener);
    listeners.set(key, set);
    return () => { set.delete(listener); if (!set.size) listeners.delete(key); };
  },
  /** To these people. */
  publish(userIds: Iterable<string>, type: string, payload: unknown) {
    for (const id of new Set(userIds)) for (const listener of [...(listeners.get(String(id)) || [])]) { try { listener(type, payload); } catch { /* a closed stream */ } }
  },
  /** To everyone connected; the payload must be safe for anyone signed in. */
  broadcast(type: string, payload: unknown) {
    for (const set of listeners.values()) for (const listener of [...set]) { try { listener(type, payload); } catch { /* a closed stream */ } }
  },
};
