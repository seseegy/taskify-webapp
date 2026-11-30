/**
 * Panggilan ke Edge Function `snippets` (tautan snippet Vault ala Gist).
 * Tabel `public_snippets` & `snippet_revisions` tidak disinkron; keadaan tautan
 * dan riwayat revisi dibaca dari server.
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

export type SnippetVisibility = 'private' | 'secret' | 'public';

export interface SnippetLink {
  visibility: SnippetVisibility;
  slug: string | null;
  token: string | null;
}

export const checkSnippetSlug = (slug: string) => call<SlugCheck>({ action: 'checkSlug', slug });

export const getSnippetLink = (snippetId: string) =>
  call<SnippetLink>({ action: 'getLink', snippetId });

export const setSnippetLink = (
  snippetId: string,
  visibility: SnippetVisibility,
  slug?: string,
  regenerate?: boolean,
) =>
  call<SnippetLink>({
    action: 'setLink',
    snippetId,
    visibility,
    ...(slug ? { slug } : {}),
    ...(regenerate ? { regenerate: true } : {}),
  });

export interface SnippetRevision {
  id: string;
  created_at: string;
  title: string;
  file_count: number;
}

export const listSnippetRevisions = async (snippetId: string) =>
  (await call<{ revisions: SnippetRevision[] }>({ action: 'listRevisions', snippetId })).revisions;

export const restoreSnippetRevision = (snippetId: string, revisionId: string) =>
  call<{ ok: true }>({ action: 'restoreRevision', snippetId, revisionId });

// ----------------------------------------------------------------------------- publik
export interface PublicSnippetFile {
  name: string;
  language: string;
  code: string;
}

export interface PublicSnippetInfo {
  title: string;
  description: string | null;
  created_at: string;
  updated_at: string;
  visibility: 'secret' | 'public';
  files: PublicSnippetFile[];
  revisions: { created_at: string; file_count: number }[];
  revision_count: number;
}

/** Isi snippet untuk halaman publik — TANPA login. null = tautan tidak ada/sudah dicabut. */
export async function fetchPublicSnippet(
  key: string,
  signal?: AbortSignal,
): Promise<PublicSnippetInfo | null> {
  const res = await fetch(`${env.supabaseUrl.replace(/\/+$/, '')}/functions/v1/snippets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'info', key }),
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Server menjawab ${res.status}`);
  return (await res.json()) as PublicSnippetInfo;
}
