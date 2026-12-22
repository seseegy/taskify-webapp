import { KeyRound, LockKeyhole } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from '@/components/ui/toast-store';
import { useUser } from '@/features/auth/auth-context';
import { SandiError, unlockWithPassword } from '../crypto';
import { forgetDevice, rememberDevice } from '../device-trust';
import { toKeyRecord } from '../sandi-data';
import { useSandiStore } from '../sandi-store';
import { useVaultKey } from '../useVaultKey';
import { UnlockScreen } from './UnlockScreen';

interface Props {
  /** Kalimat di atas layar buka: apa yang dienkripsi dan kenapa brankas perlu dibuka. */
  reason: string;
  /** Saat brankas belum ada: apa yang tetap terlihat tanpa brankas. */
  absentDescription: string;
  /** Pengguna meninggalkan layar (mis. pindah ke halaman Sandi). */
  onLeave?: () => void;
  /** Hanya dirender saat brankas TERBUKA; hasil dekripsi ikut hilang begitu brankas dikunci. */
  children: (dek: CryptoKey) => ReactNode;
}

/**
 * Gerbang brankas Sandi untuk data yang dienkripsi DEK di luar halaman Sandi (catatan & jurnal
 * terkunci). Memakai `useVaultKey`, jadi DEK usang dibuang & "Ingat perangkat ini" berlaku sama
 * seperti di halaman Sandi dan Konfigurasi Vault.
 */
export function VaultGate({ reason, absentDescription, onLeave, children }: Props) {
  const user = useUser();
  const { status, dek, keyRow } = useVaultKey();
  const unlock = useSandiStore((s) => s.unlock);

  if (status === 'syncing' || status === 'checking')
    return (
      <p className="py-8 text-center text-sm text-muted" role="status">
        Memeriksa brankas…
      </p>
    );

  if (status === 'absent')
    return (
      <EmptyState
        icon={KeyRound}
        gradient="bg-gradient-sandi"
        title="Butuh brankas Sandi"
        description={absentDescription}
      >
        <Link
          to="/sandi"
          onClick={onLeave}
          className="inline-flex min-h-11 items-center rounded-xl px-4 font-semibold text-primary transition hover:bg-surface"
        >
          Buka halaman Sandi
        </Link>
      </EmptyState>
    );

  if (!dek || !keyRow)
    return (
      <div className="space-y-3">
        <p className="flex items-start gap-2 rounded-xl p-3 text-xs text-muted glass">
          <LockKeyhole className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          {reason}
        </p>
        <UnlockScreen
          email={user.email}
          onForgot={() => {
            onLeave?.();
            toast('Pemulihan master password ada di halaman Sandi.');
          }}
          onUnlock={async (password, remember) => {
            try {
              const key = await unlockWithPassword(toKeyRecord(keyRow!), password, user.id);
              if (!key) return false;
              if (remember) await rememberDevice(key, keyRow!.wrapped_key);
              else await forgetDevice();
              unlock(key, keyRow!.wrapped_key);
              return true;
            } catch (err) {
              if (err instanceof SandiError) throw err;
              throw new Error('Gagal membuka brankas. Coba lagi.', { cause: err });
            }
          }}
        />
      </div>
    );

  return <>{children(dek)}</>;
}
