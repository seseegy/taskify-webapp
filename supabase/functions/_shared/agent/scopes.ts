// Izin agen. Satu sumber untuk server, database (policy agent_*), dan halaman Agen AI. MURNI.

export const SCOPES = [
  'tasks:read',
  'tasks:write',
  'notes:read',
  'notes:write',
  'vault:read',
  'vault:write',
  'files:read',
  'files:write',
  'files:share',
  'finance:read',
  'finance:write',
  'journal:read',
  'journal:write',
  'habits:read',
  'habits:write',
] as const;
export type Scope = (typeof SCOPES)[number];

export interface ScopeArea {
  key: string;
  label: string;
  detail: string;
  /** Punya izin ketiga, `<key>:share`: membuka isinya ke siapa pun yang punya tautan. */
  canShare?: boolean;
  /** Data yang paling pribadi: tidak masuk paket siap pakai, dan diberi peringatan. */
  personal?: boolean;
}
export const SCOPE_AREAS: ScopeArea[] = [
  { key: 'tasks', label: 'Tugas', detail: 'Tugas, subtugas, dan nama daftar' },
  { key: 'notes', label: 'Catatan', detail: 'Catatan yang tidak dikunci' },
  {
    key: 'vault',
    label: 'Vault Kode',
    detail: 'Snippet, project, dan versi zip. Bukan konfigurasi',
  },
  { key: 'files', label: 'Berkas', detail: 'Berkas sementara', canShare: true },
  { key: 'finance', label: 'Keuangan', detail: 'Dompet, transaksi, dan anggaran', personal: true },
  {
    key: 'journal',
    label: 'Jurnal',
    detail: 'Jurnal yang tidak dikunci, termasuk mood',
    personal: true,
  },
  {
    key: 'habits',
    label: 'Kebiasaan',
    detail: 'Pencapaian dan menit pemakaian HP, tanpa isi jurnal atau transaksi',
    personal: true,
  },
];

const isScope = (v: unknown): v is Scope => (SCOPES as readonly unknown[]).includes(v);

/** Buang yang tidak dikenal & dobel. `share` menyertakan `write`, dan `write` menyertakan `read`. */
export function normalizeScopes(value: unknown): Scope[] {
  const given = new Set<string>(Array.isArray(value) ? value.filter(isScope) : []);
  for (const { key } of SCOPE_AREAS) {
    if (given.has(`${key}:share`)) given.add(`${key}:write`);
    if (given.has(`${key}:write`)) given.add(`${key}:read`);
  }
  return SCOPES.filter((s) => given.has(s));
}
