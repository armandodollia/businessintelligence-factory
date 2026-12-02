/** A plain in-memory Storage for web tests: the one Node puts on the global object does not work without a file. */
export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (k) => items.get(k) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (k) => void items.delete(k),
    setItem: (k, v) => void items.set(k, String(v)),
  };
}

/** Puts a fresh in-memory Storage on `window.localStorage` and returns it. */
export function useMemoryLocalStorage(): Storage {
  const storage = memoryStorage();
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  return storage;
}
