import { describe, expect, it } from 'vitest';
import {
  accessOf,
  ago,
  describeCall,
  describeExpiry,
  describeScopes,
  setupFor,
  stateOf,
  withAccess,
} from './agent-text';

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
    expect(describeCall({ tool: 'share_file' })).toBe('menjalankan share_file');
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
