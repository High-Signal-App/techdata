import * as React from "react";
import { PINS_KEY, type PinnedItem, readPins } from "./compare";
import { readViews, type SavedView, VIEWS_KEY } from "./views";

/** One store per key across islands. Fall back to session storage, then memory. */
function localList<T>(key: string, parse: (raw: string | null) => T[]) {
  const empty: T[] = [];
  let snapshot = { items: empty, persistent: true };
  const server = snapshot;
  let loaded = false;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const init = () => {
    if (loaded) return;
    loaded = true;
    let session: string | null = null;
    try {
      session = sessionStorage.getItem(key);
    } catch {
      /* memory is still usable */
    }
    try {
      snapshot = { items: parse(session ?? localStorage.getItem(key)), persistent: session === null };
    } catch {
      snapshot = { items: parse(session), persistent: false };
    }
    // An available, empty store agrees with the server snapshot. Keep that
    // identity so subscribers do not synchronously redraw unchanged tables.
    if (!snapshot.items.length && snapshot.persistent) snapshot = server;
    addEventListener("storage", (e) => {
      if (e.key !== key && e.key !== null) return;
      snapshot = { items: parse(e.key === null ? null : e.newValue), persistent: snapshot.persistent };
      emit();
    });
    emit();
  };
  const update = (change: (items: T[]) => T[]) => {
    init();
    let current = snapshot.items;
    if (snapshot.persistent) {
      try {
        current = parse(localStorage.getItem(key));
      } catch {
        /* use the current tab’s copy if storage is unavailable */
      }
    }
    const next = change(current);
    if (next === current) return;
    const items = parse(JSON.stringify(next));
    let persistent = snapshot.persistent;
    try {
      localStorage.setItem(key, JSON.stringify(items));
      persistent = true;
      try {
        sessionStorage.removeItem(key);
      } catch {
        /* optional fallback */
      }
    } catch {
      persistent = false;
      try {
        sessionStorage.setItem(key, JSON.stringify(items));
      } catch {
        /* keep the in-memory list */
      }
    }
    snapshot = { items, persistent };
    emit();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return function useList() {
    const value = React.useSyncExternalStore(
      subscribe,
      () => snapshot,
      () => server,
    );
    React.useEffect(init, []);
    return { ...value, update };
  };
}
export const useSavedViews = localList<SavedView>(VIEWS_KEY, readViews);
export const usePins = localList<PinnedItem>(PINS_KEY, readPins);
