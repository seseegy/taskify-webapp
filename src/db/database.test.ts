import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeDatabaseError } from './database-error';

const state = vi.hoisted(() => ({
  instances: [] as { vfs: string; closed: boolean }[],
  initFailures: new Map<string, Error>(),
}));

vi.mock('@powersync/web', () => {
  class PowerSyncDatabase {
    readonly record: { vfs: string; closed: boolean };
    constructor(options: { database: { vfs: string } }) {
      this.record = { vfs: options.database.vfs, closed: false };
      state.instances.push(this.record);
    }
    async init(): Promise<void> {
      const failure = state.initFailures.get(this.record.vfs);
      if (failure) throw failure;
    }
    async close(): Promise<void> {
      this.record.closed = true;
    }
  }
  return {
    PowerSyncDatabase,
    WASQLiteVFS: { OPFSCoopSyncVFS: 'OPFSCoopSyncVFS', IDBBatchAtomicVFS: 'IDBBatchAtomicVFS' },
    createConsoleLogger: () => ({}),
    LogLevels: { debug: 0, warn: 1 },
  };
});

vi.mock('@powersync/drizzle-driver', () => ({
  wrapPowerSyncWithDrizzle: () => ({ fakeDb: true }),
  DrizzleAppSchema: class {},
}));

vi.mock('./search-index', () => ({
  setupSearchIndex: async () => true,
}));

function stubOpfs(usable: boolean) {
  vi.stubGlobal('navigator', {
    storage: {
      getDirectory: usable
        ? async () => ({})
        : async () => {
            throw new Error('ditolak');
          },
    },
  });
  vi.stubGlobal('Worker', class {});
}

async function loadOpenDatabase() {
  vi.resetModules();
  const mod = await import('./database');
  return mod.openDatabase;
}

beforeEach(() => {
  state.instances = [];
  state.initFailures = new Map();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('openDatabase', () => {
  it('memakai OPFS bila bisa dipakai dan init berhasil, lalu singleton', async () => {
    stubOpfs(true);
    const openDatabase = await loadOpenDatabase();

    const first = await openDatabase();
    const second = await openDatabase();

    expect(first.vfs).toBe('OPFSCoopSyncVFS');
    expect(second).toBe(first);
    expect(state.instances).toHaveLength(1);
  });

  it('jatuh ke IndexedDB bila OPFS gagal dibuka, dan menutup instance yang gagal', async () => {
    stubOpfs(true);
    state.initFailures.set('OPFSCoopSyncVFS', new Error('unable to open database file'));
    const openDatabase = await loadOpenDatabase();

    const handle = await openDatabase();

    expect(handle.vfs).toBe('IDBBatchAtomicVFS');
    expect(state.instances.map((i) => i.vfs)).toEqual(['OPFSCoopSyncVFS', 'IDBBatchAtomicVFS']);
    expect(state.instances[0]?.closed).toBe(true);
  });

  it('langsung memakai IndexedDB bila OPFS tidak bisa dipakai', async () => {
    stubOpfs(false);
    const openDatabase = await loadOpenDatabase();

    const handle = await openDatabase();

    expect(handle.vfs).toBe('IDBBatchAtomicVFS');
    expect(state.instances.map((i) => i.vfs)).toEqual(['IDBBatchAtomicVFS']);
  });

  it('kegagalan total tidak di-cache: panggilan berikutnya mencoba lagi', async () => {
    stubOpfs(true);
    state.initFailures.set('OPFSCoopSyncVFS', new Error('unable to open database file'));
    state.initFailures.set('IDBBatchAtomicVFS', new Error('indexeddb rusak'));
    const openDatabase = await loadOpenDatabase();

    await expect(openDatabase()).rejects.toThrow('indexeddb rusak');

    state.initFailures.delete('IDBBatchAtomicVFS');
    const handle = await openDatabase();
    expect(handle.vfs).toBe('IDBBatchAtomicVFS');
  });
});

describe('describeDatabaseError', () => {
  it('menampilkan nama galat dan rantai penyebabnya', () => {
    const cause = new Error('handle terkunci');
    cause.name = 'NoModificationAllowedError';
    const error = new Error('unable to open database file', { cause });

    expect(describeDatabaseError(error)).toBe(
      'unable to open database file ← NoModificationAllowedError: handle terkunci',
    );
  });

  it('menangani masukan bukan Error', () => {
    expect(describeDatabaseError('gagal total')).toBe('gagal total');
  });
});
