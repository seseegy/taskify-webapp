/**
 * Panggilan ke Edge Function `snippets` (tautan publik snippet Vault).
 * Tabel `public_snippets` tidak disinkron; keadaan tautan dibaca dari server.
 */
import { env } from '@/lib/env';
import { supabase } from '@/lib/supabase';
import { tempfileErrorMessage } from '@/features/tempfiles/tempfile-utils';
import type { SlugCheck } from '@/features/tempfiles/tempfile-api';

export class SnippetLinkError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'SnippetLinkError';
    this.code = code;
  }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
    throw new SnippetLinkError('Butuh koneksi internet.');
  const { data, error } = await supabase.functions.invoke<T>('snippets', { body });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    const detail = ctx
      ? await ctx.json().catch(() => null as { error?: string; code?: string } | null)
      : null;
    const d = detail as { error?: string; code?: string } | null;
    throw new SnippetLinkError(tempfileErrorMessage(d?.code, d?.error ?? error.message), d?.code);
  }
  return data as T;
}

export const checkSnippetSlug = (slug: string) => call<SlugCheck>({ action: 'checkSlug', slug });

export const setSnippetPublic = async (snippetId: string, slug: string) =>
  (await call<{ slug: string }>({ action: 'setPublic', snippetId, slug })).slug;

export const revokeSnippetPublic = (snippetId: string) =>
  call<{ ok: true }>({ action: 'revokePublic', snippetId });

export const getSnippetPublic = async (snippetId: string) =>
  (await call<{ slug: string | null }>({ action: 'getPublic', snippetId })).slug;

// ----------------------------------------------------------------------------- publik
export interface PublicSnippetInfo {
  title: string;
  language: string;
  code: string;
  description: string | null;
  updated_at: string;
}

/** Isi snippet untuk halaman publik — TANPA login. null = tautan tidak ada/sudah dicabut. */
export async function fetchPublicSnippet(
  slug: string,
  signal?: AbortSignal,
): Promise<PublicSnippetInfo | null> {
  const res = await fetch(`${env.supabaseUrl.replace(/\/+$/, '')}/functions/v1/snippets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'info', slug }),
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Server menjawab ${res.status}`);
  return (await res.json()) as PublicSnippetInfo;
}
