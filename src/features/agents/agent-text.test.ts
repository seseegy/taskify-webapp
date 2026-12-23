import { describe, expect, it } from 'vitest';
import {
  accessOf,
  ago,
  canShare,
  describeCall,
  describeExpiry,
  describeScopes,
  PRESETS,
  setupFor,
  stateOf,
  withAccess,
  withShare,
} from './agent-text';
import { SCOPE_AREAS } from '../../../supabase/functions/_shared/agent/scopes.ts';

const NOW = Date.parse('2026-12-23T03:00:00Z');
const after = (days: number) => new Date(NOW + days * 86_400_000).toISOString();

describe('izin', () => {
  it('menulis selalu menyertakan membaca, dan bisa dimatikan per bagian', () => {
    const write = withAccess([], 'tasks', 'write');
    expect(write).toEqual(['tasks:read', 'tasks:write']);
    expect(accessOf(write, 'tasks')).toBe('write');
    expect(withAccess(write, 'tasks', 'read')).toEqual(['tasks:read']);
    expect(withAccess(write, 'tasks', 'none')).toEqual([]);
  });
  it('dijelaskan singkat', () => {
    expect(describeScopes(['tasks:read', 'tasks:write', 'notes:read', 'notes:write'])).toBe(
      'Tugas, Catatan',
    );
    expect(describeScopes(['tasks:read', 'tasks:write', 'notes:read'])).toBe(
      'Tugas, Catatan (baca saja)',
    );
    expect(describeScopes(['tasks:read'])).toBe('Tugas · baca saja');
    expect(describeScopes([])).toBe('Tanpa izin');
  });
});

describe('izin membagikan', () => {
  it('menyertakan menulis, bertahan saat akses tetap menulis, dan hilang saat diturunkan', () => {
    const share = withShare([], 'files', true);
    expect(share).toEqual(['files:read', 'files:write', 'files:share']);
    expect(canShare(withAccess(share, 'files', 'write'), 'files')).toBe(true);
    expect(withAccess(share, 'files', 'read')).toEqual(['files:read']);
    expect(withShare(share, 'files', false)).toEqual(['files:read', 'files:write']);
    expect(describeScopes(share)).toBe('Berkas (bisa membagikan)');
  });
  it('tidak ada paket siap pakai yang bisa membagikan', () => {
    expect(PRESETS.some((p) => canShare(p.scopes, 'files'))).toBe(false);
  });
});

describe('waktu', () => {
  it('keadaan mengikuti masa berlaku', () => {
    expect(
      [null, after(30), after(3), after(-1)].map((expires_at) => stateOf({ expires_at }, NOW)),
    ).toEqual(['active', 'active', 'expiring', 'expired']);
    expect(describeExpiry(after(12), NOW)).toBe('Berakhir 12 hari lagi');
    expect(describeExpiry(null, NOW)).toBe('Tanpa batas waktu');
  });
  it('selisih waktu', () => {
    expect([0, 5 / 1440, 3 / 24, 4].map((d) => ago(after(-d), NOW))).toEqual([
      'baru saja',
      '5 menit lalu',
      '3 jam lalu',
      '4 hari lalu',
    ]);
  });
});

describe('teks', () => {
  it('alat baru yang belum dikenal tetap punya kalimat', () => {
    expect(describeCall({ tool: 'create_task' })).toBe('membuat tugas');
    expect(describeCall({ tool: 'alat_baru' })).toBe('menjalankan alat_baru');
  });
  it('token tidak pernah ditaruh di alamat', () => {
    const url = 'https://x.test/functions/v1/mcp?forceFunctionRegion=r';
    for (const kind of ['claude-code', 'claude', 'cursor', 'other'] as const) {
      const { code } = setupFor(kind, url, 'tsk_rahasia');
      expect(code).toContain('Bearer tsk_rahasia');
      expect(code).not.toMatch(/https:\S*tsk_/);
    }
    expect(JSON.parse(setupFor('cursor', url, 't').code)).toMatchObject({
      mcpServers: { taskify: { url } },
    });
  });
});

it('data pribadi tidak masuk paket siap pakai, dan setiap alat yang menulis punya kalimat', async () => {
  const personal = SCOPE_AREAS.filter((a) => a.personal).map((a) => a.key);
  expect(personal).toEqual(['finance', 'journal', 'habits']);
  for (const p of PRESETS)
    for (const area of personal) expect(accessOf(p.scopes, area), p.key).toBe('none');
  const { financeTools } =
    await import('../../../supabase/functions/_shared/agent/tools/finance.ts');
  const { journalTools } =
    await import('../../../supabase/functions/_shared/agent/tools/journal.ts');
  const { habitTools } = await import('../../../supabase/functions/_shared/agent/tools/habits.ts');
  for (const tool of [...financeTools, ...journalTools, ...habitTools].filter((t) => t.write))
    expect(describeCall({ tool: tool.name })).not.toContain(tool.name);
});
