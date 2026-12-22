import { describe, expect, it } from 'vitest';
import {
  clearAllUnsavedLocked,
  clearUnsavedLocked,
  isLocked,
  lockedColumns,
  resolveRestore,
  stashUnsavedLocked,
  takeUnsavedLocked,
  unlockedColumns,
} from './locked';

describe('catatan & jurnal terkunci · kolom yang ditulis', () => {
  it('mengunci: ciphertext + isi teks biasa dikosongkan dalam satu update (jurnal juga mood)', () => {
    expect(lockedColumns('notes', 'ref.ct')).toEqual({ enc: 'ref.ct', content: '' });
    expect(lockedColumns('journal_entries', 'ref.ct')).toEqual({
      enc: 'ref.ct',
      content: '',
      mood: null,
    });
  });

  it('melepas kunci: enc dikosongkan, isi (dan mood jurnal) kembali', () => {
    expect(unlockedColumns('notes', { content: 'isi', mood: 4 })).toEqual({
      enc: null,
      content: 'isi',
    });
    expect(unlockedColumns('journal_entries', { content: 'isi', mood: 4 })).toEqual({
      enc: null,
      content: 'isi',
      mood: 4,
    });
  });

  it('terkunci hanya bila enc terisi', () => {
    expect(isLocked({ enc: 'x' })).toBe(true);
    expect(isLocked({ enc: null })).toBe(false);
    expect(isLocked(null)).toBe(false);
  });
});

describe('catatan & jurnal terkunci · ketikan saat brankas keburu terkunci', () => {
  it('disimpan per tabel & baris beserta ciphertext dasarnya, diambil sekali saja', () => {
    stashUnsavedLocked('notes', 'a', { content: 'ketikan', mood: null }, 'enc-1');
    stashUnsavedLocked('journal_entries', 'a', { content: 'jurnal', mood: 4 }, 'enc-2');
    expect(takeUnsavedLocked('notes', 'b')).toBeNull();
    expect(takeUnsavedLocked('notes', 'a')).toEqual({
      payload: { content: 'ketikan', mood: null },
      baseEnc: 'enc-1',
    });
    expect(takeUnsavedLocked('notes', 'a')).toBeNull();
    expect(takeUnsavedLocked('journal_entries', 'a')?.payload).toEqual({
      content: 'jurnal',
      mood: 4,
    });
  });

  it('versi terbaru menang; simpan yang berhasil & keluar akun menghapusnya', () => {
    stashUnsavedLocked('notes', 'x', { content: 'lama', mood: null }, 'e');
    stashUnsavedLocked('notes', 'x', { content: 'baru', mood: null }, 'e');
    expect(takeUnsavedLocked('notes', 'x')?.payload.content).toBe('baru');
    stashUnsavedLocked('notes', 'y', { content: 'z', mood: null }, 'e');
    clearUnsavedLocked('notes', 'y');
    expect(takeUnsavedLocked('notes', 'y')).toBeNull();
    stashUnsavedLocked('notes', 'p', { content: 'rahasia', mood: null }, 'e');
    stashUnsavedLocked('journal_entries', 'q', { content: 'rahasia', mood: 1 }, 'e');
    clearAllUnsavedLocked();
    expect(takeUnsavedLocked('notes', 'p')).toBeNull();
    expect(takeUnsavedLocked('journal_entries', 'q')).toBeNull();
  });

  it('dikembalikan HANYA bila baris belum berubah sejak ketikan itu', () => {
    const decrypted = { content: 'dari server', mood: 2 };
    const pending = { payload: { content: 'ketikan', mood: 5 }, baseEnc: 'enc-1' };
    expect(resolveRestore(null, 'enc-1', decrypted)).toEqual({
      payload: decrypted,
      restored: false,
      stale: false,
    });
    expect(resolveRestore(pending, 'enc-1', decrypted)).toEqual({
      payload: pending.payload,
      restored: true,
      stale: false,
    });
    // Diubah di perangkat lain sejak itu → versi terbaru, ketikan lama tidak menimpanya.
    expect(resolveRestore(pending, 'enc-2', decrypted)).toEqual({
      payload: decrypted,
      restored: false,
      stale: true,
    });
  });
});
