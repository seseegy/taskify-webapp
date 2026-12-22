import { eq } from 'drizzle-orm';
import { useEffect, useMemo, useState } from 'react';
import { useDatabase } from '@/db/database-context';
import { touch } from '@/db/mutations';
import { journalEntries, notes } from '@/db/schema';
import { useUser } from '@/features/auth/auth-context';
import { decryptLocked, encryptLocked, type LockedPayload, type LockedTable } from './crypto';
import { currentKeyRef } from './sandi-store';

/**
 * Catatan & entri jurnal TERKUNCI (kolom `enc`, migrasi …_locked_notes.sql).
 *
 * Bentuk baris di database:
 *   tidak terkunci   enc = null, content (+ mood) teks biasa
 *   terkunci         enc = ciphertext { content, mood }, content = '' dan mood = null
 * Server menolak baris terkunci yang masih membawa isi teks biasa (CHECK), jadi setiap penulisan
 * di sini selalu mengosongkan/mengisi pasangan kolom itu BERSAMAAN dalam satu UPDATE.
 */
export interface LockableRow {
  id: string;
  enc: string | null;
}

/** Baris terkunci? Satu-satunya penentu: `enc` terisi. */
export const isLocked = (row: { enc: string | null } | null | undefined): boolean =>
  row?.enc != null;

/** Teks pengganti pratinjau untuk baris terkunci (daftar, kalender, pencarian…). */
export const LOCKED_PREVIEW = 'Terkunci — buka brankas Sandi untuk membaca';

const tableOf = (table: LockedTable) => (table === 'notes' ? notes : journalEntries);

/**
 * Kolom yang ditulis saat MENGUNCI: ciphertext + isi teks biasa dikosongkan (jurnal juga mood) —
 * dalam SATU update, karena server menolak baris terkunci yang masih membawa isi (CHECK).
 */
export function lockedColumns(table: LockedTable, enc: string) {
  return table === 'notes' ? { enc, content: '' } : { enc, content: '', mood: null };
}

/** Kolom yang ditulis saat MELEPAS kunci: isi hasil dekripsi kembali menjadi teks biasa. */
export function unlockedColumns(table: LockedTable, payload: LockedPayload) {
  return table === 'notes'
    ? { enc: null, content: payload.content }
    : { enc: null, content: payload.content, mood: payload.mood };
}

export function useLockedActions(table: LockedTable) {
  const { db } = useDatabase();
  const userId = useUser().id;

  return useMemo(() => {
    const t = tableOf(table);
    const seal = async (dek: CryptoKey, id: string, payload: LockedPayload) =>
      encryptLocked(dek, userId, table, id, payload, await currentKeyRef(dek));

    return {
      /** Kunci: isi (+ mood) dipindah ke ciphertext; kolom teks biasa dikosongkan. */
      async lock(dek: CryptoKey, id: string, payload: LockedPayload) {
        const enc = await seal(dek, id, payload);
        await db
          .update(t)
          .set(touch(lockedColumns(table, enc)))
          .where(eq(t.id, id));
      },

      /**
       * Simpan isi baru baris yang TETAP terkunci (simpan otomatis editor). Menulis pasangan
       * lengkap (ciphertext + isi kosong), bukan `enc` saja: bila kuncinya baru dilepas perangkat
       * lain dan sudah tersinkron, baris lokal berisi teks biasa — `enc` saja akan menjadi
       * "terkunci tapi berisi" yang ditolak server.
       */
      async save(dek: CryptoKey, id: string, payload: LockedPayload) {
        const enc = await seal(dek, id, payload);
        await db
          .update(t)
          .set(touch(lockedColumns(table, enc)))
          .where(eq(t.id, id));
      },

      /** Lepas kunci: isi hasil dekripsi kembali menjadi teks biasa. */
      async unlock(id: string, payload: LockedPayload) {
        await db
          .update(t)
          .set(touch(unlockedColumns(table, payload)))
          .where(eq(t.id, id));
      },
    };
  }, [db, userId, table]);
}

export type LockedState =
  { status: 'loading' } | { status: 'ready'; payload: LockedPayload } | { status: 'failed' };

/**
 * Dekripsi isi satu baris terkunci SEKALI saat dibuka. Hanya dipakai di dalam `VaultGate` (DEK
 * tersedia). Hasilnya HANYA di memori komponen — tidak pernah ditulis kembali sebagai teks biasa
 * kecuali pengguna memilih "Lepas kunci".
 *
 * Sengaja tidak mendekripsi ulang saat `enc` berubah: tiap simpan otomatis editor mengganti `enc`,
 * dan selama mengedit ketikan lokal adalah sumber kebenaran (sama dengan catatan biasa). Mendekripsi
 * ulang akan memasang ulang editor di tengah mengetik.
 */
export function useLockedPayload(
  table: LockedTable,
  row: LockableRow,
  dek: CryptoKey,
): LockedState {
  const userId = useUser().id;
  const [state, setState] = useState<{ key: string; value: LockedState } | null>(null);
  const key = `${table}/${row.id}`;
  const enc = row.enc;
  const done = state?.key === key;

  useEffect(() => {
    if (done || !enc) return;
    let cancelled = false;
    void decryptLocked(dek, userId, table, row.id, enc).then(
      (payload) => !cancelled && setState({ key, value: { status: 'ready', payload } }),
      () => !cancelled && setState({ key, value: { status: 'failed' } }),
    );
    return () => {
      cancelled = true;
    };
  }, [done, enc, dek, userId, table, row.id, key]);

  return done ? state!.value : { status: 'loading' };
}
