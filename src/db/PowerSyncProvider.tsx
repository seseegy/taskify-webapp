import { PowerSyncContext } from '@powersync/react';
import { useEffect, useState, type ReactNode } from 'react';
import { SplashScreen } from '@/components/layout/SplashScreen';
import { useUser } from '@/features/auth/auth-context';
import { clearDeviceData } from '@/features/settings/clear-device-data';
import { connector } from './connector';
import { openDatabase, type DatabaseHandle } from './database';
import { describeDatabaseError } from './database-error';
import { DatabaseContext } from './database-context';
import { mustWipeFor, readDbOwner, wipeLocalDatabase, writeDbOwner } from './local-reset';

/**
 * Membuka DB lokal lalu menghubungkan sync ke PowerSync Service.
 * Dipasang HANYA setelah user login (fetchCredentials butuh sesi Supabase).
 * Saat offline, connect() tetap aman — PowerSync akan mencoba ulang otomatis.
 *
 * Bila database lokal milik akun LAIN (sesi sebelumnya berakhir tanpa tombol Keluar), isinya
 * dikosongkan dulu sebelum ditampilkan / disinkron (lihat local-reset.ts).
 */
export function PowerSyncProvider({ children }: { children: ReactNode }) {
  const [handle, setHandle] = useState<DatabaseHandle | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const userId = useUser().id;

  useEffect(() => {
    let cancelled = false;
    let opened: DatabaseHandle | null = null;
    openDatabase()
      .then(async (h) => {
        if (cancelled) return;
        if (mustWipeFor(readDbOwner(), userId)) {
          await wipeLocalDatabase(h.powerSync);
          await clearDeviceData();
        }
        writeDbOwner(userId);
        if (cancelled) return;
        opened = h;
        setHandle(h);
        await h.powerSync.connect(connector, { crudUploadThrottleMs: 1000 });
        // Minta browser agar tidak menghapus data offline saat penyimpanan menipis
        void navigator.storage?.persist?.();
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)));
      });
    return () => {
      cancelled = true;
      // Database lokal adalah singleton (openDatabase) dan TETAP terbuka setelah provider ini
      // dilepas — mis. gerbang MFA menutup aplikasi karena sesi turun ke aal1, atau akun
      // berganti. Tanpa disconnect, sync & unggah berjalan terus di belakang layar dengan sesi
      // yang sudah tidak berhak. Mount berikutnya memanggil connect() lagi.
      if (opened) void opened.powerSync.disconnect();
    };
    // userId sengaja tidak memicu ulang: App memasang provider dengan key = user, jadi akun lain
    // selalu berarti mount baru. `attempt` adalah percobaan ulang manual dari layar error.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  if (error) {
    return (
      <SplashScreen
        title="Database lokal gagal dibuka"
        message={describeDatabaseError(error)}
        action={{
          label: 'Coba lagi',
          onClick: () => {
            setError(null);
            setAttempt((a) => a + 1);
          },
        }}
      />
    );
  }

  if (!handle) return <SplashScreen message="Menyiapkan database lokal…" />;

  return (
    <DatabaseContext.Provider value={handle}>
      <PowerSyncContext.Provider value={handle.powerSync}>{children}</PowerSyncContext.Provider>
    </DatabaseContext.Provider>
  );
}
