import { LockKeyhole, LockKeyholeOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { askConfirm } from '@/components/ui/confirm-store';
import { Sheet } from '@/components/ui/Sheet';
import { toast } from '@/components/ui/toast-store';
import { useVaultKey } from '../useVaultKey';
import { VaultGate } from './VaultGate';

interface Props {
  locked: boolean;
  /** "catatan" / "entri jurnal" — dipakai di label & pesan. */
  noun: string;
  /** Kunci dengan DEK brankas yang terbuka. */
  onLock: (dek: CryptoKey) => Promise<void>;
  /** Lepas kunci (isi kembali menjadi teks biasa). Hanya dipanggil dari editor yang terbuka. */
  onUnlock: () => Promise<void>;
}

/**
 * Tombol "Kunci dengan Sandi" / "Lepas kunci" di kepala editor catatan & jurnal. Mengunci butuh
 * brankas TERBUKA: bila masih terkunci, sheet buka brankas tampil lalu penguncian berjalan begitu
 * brankas terbuka.
 */
export function LockToggle({ locked, noun, onLock, onUnlock }: Props) {
  const { dek } = useVaultKey();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const runLock = async (key: CryptoKey) => {
    setBusy(true);
    try {
      await onLock(key);
      toast(`Isi ${noun} dikunci dengan Sandi`, { tone: 'success' });
    } catch (err) {
      toast(err instanceof Error ? err.message : `Gagal mengunci ${noun}.`, { tone: 'danger' });
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };

  const unlock = async () => {
    const ok = await askConfirm({
      title: `Lepas kunci ${noun}?`,
      description:
        'Isinya kembali tersimpan sebagai teks biasa di server & perangkat lain, dan bisa dicari lagi.',
      confirmLabel: 'Lepas kunci',
      tone: 'default',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await onUnlock();
      toast(`Kunci ${noun} dilepas`);
    } catch (err) {
      toast(err instanceof Error ? err.message : `Gagal melepas kunci ${noun}.`, {
        tone: 'danger',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        disabled={busy}
        aria-label={locked ? `Lepas kunci ${noun}` : `Kunci ${noun} dengan Sandi`}
        title={locked ? 'Lepas kunci' : 'Kunci dengan Sandi'}
        aria-pressed={locked}
        className={locked ? 'text-primary' : undefined}
        onClick={() => {
          if (locked) void unlock();
          else if (dek) void runLock(dek);
          else setAsking(true);
        }}
      >
        {locked ? <LockKeyhole /> : <LockKeyholeOpen />}
      </Button>
      <Sheet open={asking} onClose={() => setAsking(false)} title={`Kunci ${noun}`}>
        <VaultGate
          reason={`Isi ${noun} akan dienkripsi dengan kunci brankas Sandi. Buka brankas untuk menguncinya.`}
          absentDescription={`Mengunci ${noun} memakai kunci brankas Sandi, jadi brankasnya harus dibuat lebih dulu.`}
          onLeave={() => setAsking(false)}
        >
          {(key) => <LockOnce run={() => runLock(key)} />}
        </VaultGate>
      </Sheet>
    </>
  );
}

/** Jalankan penguncian SEKALI begitu brankas terbuka di dalam sheet. */
function LockOnce({ run }: { run: () => Promise<void> }) {
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run();
  }, [run]);
  return (
    <p className="py-8 text-center text-sm text-muted" role="status">
      Mengunci…
    </p>
  );
}
