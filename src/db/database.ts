import { wrapPowerSyncWithDrizzle, type PowerSyncSQLiteDatabase } from '@powersync/drizzle-driver';
import { createConsoleLogger, LogLevels, PowerSyncDatabase, WASQLiteVFS } from '@powersync/web';
import { AppSchema, drizzleSchema } from './schema';
import { setupSearchIndex } from './search-index';

export type AppDatabase = PowerSyncSQLiteDatabase<typeof drizzleSchema>;

export interface DatabaseHandle {
  powerSync: PowerSyncDatabase;
  db: AppDatabase;
  vfs: WASQLiteVFS;
  /** true jika indeks FTS5 aktif (lihat search-index.ts) */
  fts: boolean;
}

const DB_FILENAME = 'taskify.db';

/**
 * Cek apakah OPFS benar-benar bisa dipakai (bukan sekadar API-nya ada).
 * Safari Private Browsing mengekspos API OPFS tetapi menolak getDirectory().
 *
 * Catatan: cek ini hanya membuktikan getDirectory() di thread utama. Worker
 * wa-sqlite masih bisa gagal membuat sync access handle (mis. handle lama
 * belum terlepas, kuota habis, browser menolak) — kegagalan itu ditangani
 * fallback IndexedDB di openDatabaseOnce().
 */
async function isOPFSUsable(): Promise<boolean> {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.storage?.getDirectory !== 'function' ||
    typeof Worker !== 'function'
  ) {
    return false;
  }
  try {
    await navigator.storage.getDirectory();
    return true;
  } catch {
    return false;
  }
}

async function openWithVfs(vfs: WASQLiteVFS): Promise<DatabaseHandle> {
  const logger = createConsoleLogger({
    minLevel: import.meta.env.DEV ? LogLevels.debug : LogLevels.warn,
  });

  const powerSync = new PowerSyncDatabase({
    schema: AppSchema,
    database: { dbFilename: DB_FILENAME, vfs },
    logger,
  });
  try {
    await powerSync.init();
  } catch (e) {
    // Instance yang gagal init tidak boleh ditinggalkan: worker-nya bisa
    // masih memegang handle file dan menggagalkan percobaan berikutnya.
    await powerSync.close().catch(() => undefined);
    throw e;
  }

  const fts = await setupSearchIndex(powerSync).catch((e: unknown) => {
    console.error('[search] gagal menyiapkan indeks', e);
    return false;
  });

  const db = wrapPowerSyncWithDrizzle(powerSync, { schema: drizzleSchema });
  return { powerSync, db, vfs, fts };
}

async function openDatabaseOnce(): Promise<DatabaseHandle> {
  if (!(await isOPFSUsable())) {
    return openWithVfs(WASQLiteVFS.IDBBatchAtomicVFS);
  }
  try {
    return await openWithVfs(WASQLiteVFS.OPFSCoopSyncVFS);
  } catch (e) {
    // OPFS lolos cek awal tetapi gagal dibuka (handle terkunci, kuota,
    // browser menolak). IndexedDB adalah database terpisah: isinya kosong
    // lalu tersinkron ulang dari server, jauh lebih baik daripada aplikasi
    // berhenti di layar error. Perubahan lokal yang belum tersinkron dari
    // database OPFS lama tidak ikut — database itu memang tidak bisa dibuka.
    console.error('[db] database OPFS gagal dibuka, jatuh ke IndexedDB', e);
    return openWithVfs(WASQLiteVFS.IDBBatchAtomicVFS);
  }
}

let handlePromise: Promise<DatabaseHandle> | null = null;

/**
 * Membuka database lokal (singleton). Belum terhubung ke server —
 * koneksi sync dilakukan oleh PowerSyncProvider setelah user login.
 *
 * VFS: OPFSCoopSyncVFS (cepat, multi-tab, kompatibel Safari) dengan fallback
 * IndexedDB — dipilih di awal bila OPFS tidak bisa dipakai, dan dipakai
 * sebagai penyelamat bila OPFS gagal dibuka saat init.
 *
 * Kegagalan TIDAK di-cache: singleton direset agar panggilan berikutnya
 * (mis. tombol "Coba lagi") benar-benar mencoba membuka lagi.
 */
export function openDatabase(): Promise<DatabaseHandle> {
  handlePromise ??= openDatabaseOnce().catch((e: unknown) => {
    handlePromise = null;
    throw e;
  });
  return handlePromise;
}
