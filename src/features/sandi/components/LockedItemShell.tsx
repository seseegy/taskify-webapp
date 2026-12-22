import { ArrowLeft, Lock, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';

interface LockedItemShellProps {
  title: string;
  /** Kata benda untuk label aksi, mis. "catatan" atau "entri". */
  noun: string;
  trashed: boolean;
  onBack: () => void;
  onRemove: () => void;
  onRestore: () => void;
  /** Isi (biasanya `VaultGate`); `onOpenChange(true)` dipanggil selama editornya tampil. */
  children: (onOpenChange: (open: boolean) => void) => ReactNode;
}

/**
 * Bingkai catatan/entri jurnal TERKUNCI. Selama isinya belum terbuka (brankas terkunci, sedang
 * dibuka, atau gagal didekripsi) bingkai menampilkan judul + aksi Hapus/Pulihkan, supaya item
 * yang tidak bisa dibuka (rusak, master password terlupa) tetap bisa dibuang. Begitu editornya
 * tampil, header ini disembunyikan — editor punya judul & tombol hapusnya sendiri.
 */
export function LockedItemShell({
  title,
  noun,
  trashed,
  onBack,
  onRemove,
  onRestore,
  children,
}: LockedItemShellProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-4">
      {!open && (
        <>
          <div className="flex items-center gap-2">
            <Button
              size="icon"
              variant="ghost"
              aria-label="Kembali ke daftar"
              onClick={onBack}
              className="lg:hidden"
            >
              <ArrowLeft />
            </Button>
            <Lock className="size-4 shrink-0 text-muted" aria-hidden />
            <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{title}</h2>
            {!trashed && (
              <Button
                size="icon"
                variant="ghost"
                aria-label={`Hapus ${noun}`}
                className="text-danger"
                onClick={() => {
                  onRemove();
                  onBack();
                }}
              >
                <Trash2 />
              </Button>
            )}
          </div>
          {trashed && (
            <div className="flex items-center justify-between gap-2 rounded-xl bg-warning/10 px-3 py-2 text-sm text-warning">
              {noun === 'entri' ? 'Entri' : 'Catatan'} ini ada di Sampah.
              <Button size="sm" variant="secondary" onClick={onRestore}>
                <RotateCcw /> Pulihkan
              </Button>
            </div>
          )}
        </>
      )}
      {children(setOpen)}
    </div>
  );
}

/** Tandai isi terkunci sedang tampil selama komponen ini terpasang (lihat `LockedItemShell`). */
export function OpenWhile({
  onOpenChange,
  children,
}: {
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  useEffect(() => {
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [onOpenChange]);
  return children;
}
