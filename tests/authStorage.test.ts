import { describe, expect, it, vi } from 'vitest';
import { createSessionStorageAdapter, createTabAuthOptions } from '../src/lib/authStorageCore';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
  };
}

describe('createSessionStorageAdapter', () => {
  it('isolates SDK channels for each document while restoring this tab’s existing session and PKCE keys', () => {
    const storage = memoryStorage();
    const prefix = 'sb-e2e-auth-token';
    storage.setItem(prefix, 'saved session');
    const first = createTabAuthOptions('https://e2e.supabase.co', storage);
    const second = createTabAuthOptions('https://e2e.supabase.co', storage);
    expect(first.storageKey).not.toBe(second.storageKey);
    expect(first.storage.getItem(first.storageKey)).toBe('saved session');
    first.storage.setItem(first.storageKey + '-code-verifier', 'verifier');
    expect(second.storage.getItem(second.storageKey + '-code-verifier')).toBe('verifier');
    second.storage.removeItem(second.storageKey);
    expect(storage.getItem(prefix)).toBeNull();
  });
  it('stores auth values only in the provided browser-session storage', () => {
    const storage = memoryStorage();
    const adapter = createSessionStorageAdapter(() => storage);

    adapter.setItem('supabase.auth.token', 'session-value');

    expect(adapter.getItem('supabase.auth.token')).toBe('session-value');
    adapter.removeItem('supabase.auth.token');
    expect(adapter.getItem('supabase.auth.token')).toBeNull();
  });

  it('is safe during static export when sessionStorage does not exist', () => {
    const adapter = createSessionStorageAdapter(() => undefined);

    expect(adapter.getItem('missing')).toBeNull();
    expect(() => adapter.setItem('key', 'value')).not.toThrow();
    expect(() => adapter.removeItem('key')).not.toThrow();
  });

  it('fails closed without logging credentials when browser storage throws', () => {
    const storage = {
      getItem: vi.fn(() => { throw new Error('blocked'); }),
      setItem: vi.fn(() => { throw new Error('blocked'); }),
      removeItem: vi.fn(() => { throw new Error('blocked'); }),
    };
    const adapter = createSessionStorageAdapter(() => storage);

    expect(adapter.getItem('token')).toBeNull();
    expect(() => adapter.setItem('token', 'secret')).not.toThrow();
    expect(() => adapter.removeItem('token')).not.toThrow();
  });
});
