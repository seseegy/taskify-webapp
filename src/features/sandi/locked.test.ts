import { describe, expect, it } from 'vitest';
import { isLocked, lockedColumns, unlockedColumns } from './locked';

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
