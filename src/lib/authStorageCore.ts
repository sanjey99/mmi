export interface SessionStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/** The SDK uses its storage key as a BroadcastChannel name. Isolate that channel
 * per document, while keeping the existing per-tab session across reloads. */
export function createTabAuthOptions(supabaseUrl: string, storage: SessionStorageLike) {
  const projectKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  const documentId = crypto.getRandomValues(new Uint32Array(4)).join('-');
  const storageKey = `${projectKey}:${documentId}`;
  const persistentKey = (key: string) => key === storageKey || key.startsWith(storageKey + '-')
    ? projectKey + key.slice(storageKey.length)
    : key;
  return {
    storageKey,
    storage: {
      getItem: (key: string) => storage.getItem(persistentKey(key)),
      setItem: (key: string, value: string) => storage.setItem(persistentKey(key), value),
      removeItem: (key: string) => storage.removeItem(persistentKey(key)),
    },
  };
}

export function createSessionStorageAdapter(
  getStorage: () => SessionStorageLike | undefined,
) {
  return {
    getItem(key: string): string | null {
      try {
        return getStorage()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      try {
        getStorage()?.setItem(key, value);
      } catch {
        // Authentication remains in memory when browser storage is blocked.
      }
    },
    removeItem(key: string): void {
      try {
        getStorage()?.removeItem(key);
      } catch {
        // Sign-out still clears the in-memory Supabase session.
      }
    },
  };
}
