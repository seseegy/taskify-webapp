// Izin agen. Satu sumber untuk server, database (policy agent_*), dan halaman Agen AI. MURNI.

export const SCOPES = ['tasks:read', 'tasks:write', 'notes:read', 'notes:write'] as const;
export type Scope = (typeof SCOPES)[number];

export interface ScopeArea {
  key: string;
  label: string;
  detail: string;
}
export const SCOPE_AREAS: ScopeArea[] = [
  { key: 'tasks', label: 'Tugas', detail: 'Tugas, subtugas, dan nama daftar' },
  { key: 'notes', label: 'Catatan', detail: 'Catatan yang tidak dikunci' },
];

const isScope = (v: unknown): v is Scope => (SCOPES as readonly unknown[]).includes(v);

/** Buang yang tidak dikenal & dobel; `write` selalu menyertakan `read` bagian yang sama. */
export function normalizeScopes(value: unknown): Scope[] {
  const given = new Set(Array.isArray(value) ? value.filter(isScope) : []);
  for (const s of [...given])
    if (s.endsWith(':write')) given.add(s.replace(':write', ':read') as Scope);
  return SCOPES.filter((s) => given.has(s));
}
