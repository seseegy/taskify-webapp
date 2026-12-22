import { describe, expect, it } from 'vitest';
import {
  clearUnsavedLocked,
  isLocked,
  lockedColumns,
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
  it('disimpan per tabel & baris, diambil sekali saja', () => {
    stashUnsavedLocked('notes', 'a', { content: 'ketikan', mood: null });
    stashUnsavedLocked('journal_entries', 'a', { content: 'jurnal', mood: 4 });
    expect(takeUnsavedLocked('notes', 'b')).toBeNull();
    expect(takeUnsavedLocked('notes', 'a')).toEqual({ content: 'ketikan', mood: null });
    expect(takeUnsavedLocked('notes', 'a')).toBeNull();
    expect(takeUnsavedLocked('journal_entries', 'a')).toEqual({ content: 'jurnal', mood: 4 });
  });

  it('versi terbaru menang; simpan yang berhasil menghapusnya', () => {
    stashUnsavedLocked('notes', 'x', { content: 'lama', mood: null });
    stashUnsavedLocked('notes', 'x', { content: 'baru', mood: null });
    expect(takeUnsavedLocked('notes', 'x')?.content).toBe('baru');
    stashUnsavedLocked('notes', 'y', { content: 'z', mood: null });
    clearUnsavedLocked('notes', 'y');
    expect(takeUnsavedLocked('notes', 'y')).toBeNull();
  });
});
