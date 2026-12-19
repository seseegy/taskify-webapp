import { describe, expect, it } from 'vitest';
import { nextOccurrenceId, nextSubtaskId } from './task-ids';

// Vektor yang sama diuji di APK (core/domain TaskIdsTest) — kedua aplikasi wajib menghasilkan
// ID yang sama agar kejadian berikutnya dari dua perangkat menyatu menjadi satu baris.
const SERIES = '0193b3c4-1111-7000-8000-000000000001';

describe('task-ids', () => {
  it('deterministik per (seri, tanggal)', async () => {
    const a = await nextOccurrenceId(SERIES, '2027-01-01');
    expect(a).toBe(await nextOccurrenceId(SERIES, '2027-01-01'));
    expect(a).not.toBe(await nextOccurrenceId(SERIES, '2027-02-01'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('cocok dengan vektor lintas aplikasi', async () => {
    const next = await nextOccurrenceId(SERIES, '2027-01-01');
    expect(next).toBe('fad88a27-4f3c-8204-bb47-178aaa7f019e');
    expect(await nextSubtaskId(next, '0193b3c4-2222-7000-8000-000000000002')).toBe(
      '7377053a-f479-805f-ad9d-35cb0226712f',
    );
  });
});
