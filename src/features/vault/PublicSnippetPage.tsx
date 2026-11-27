import { Check, CodeXml, Copy, FileQuestion, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { parseTimestamp } from '@/lib/date';
import { fetchPublicSnippet, type PublicSnippetInfo } from './snippet-api';

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error' }
  | { kind: 'ready'; info: PublicSnippetInfo };

/**
 * Halaman snippet publik (`/snippet/<slug>`). Dibuka TANPA login, read-only.
 * Tampilan mengikuti bahasa visual APK Taskify (header modul Vault Kode + kartu IndexCard),
 * sama seperti halaman unduh Berkas publik.
 */
export function PublicSnippetPage({ slug }: { slug: string | null }) {
  const [state, setState] = useState<State>(slug ? { kind: 'loading' } : { kind: 'missing' });
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    document.title = 'Snippet · Taskify';
    if (!slug) return;
    const ctrl = new AbortController();
    fetchPublicSnippet(slug, ctrl.signal)
      .then((info) => {
        if (info) document.title = `${info.title} · Taskify`;
        setState(info ? { kind: 'ready', info } : { kind: 'missing' });
      })
      .catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setState({ kind: 'error' });
      });
    return () => ctrl.abort();
  }, [slug, attempt]);

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard ditolak peramban: kode tetap bisa dipilih manual
    }
  };

  return (
    <main className="unduh-page snippet-page min-h-dvh">
      <div className="mx-auto w-full max-w-2xl px-5 pt-12 pb-12">
        <span className="unduh-tab inline-flex items-center gap-1.5 rounded-[10px] py-1.5 pr-3 pl-2.5 text-xs font-bold tracking-wide">
          <CodeXml className="size-4" aria-hidden="true" />
          VAULT KODE
        </span>
        <h1 className="unduh-title mt-3.5 text-4xl leading-[42px]">
          {state.kind === 'ready' ? state.info.title : 'Snippet'}
        </h1>
        <p className="unduh-subtitle mt-0.5 text-base">Snippet kode &amp; arsip project</p>
        <div className="unduh-rule mt-3.5" aria-hidden="true" />

        <section aria-live="polite" className="unduh-card mt-6 flex animate-fade-up overflow-hidden">
          <div className="unduh-accent-bar my-3.5 w-1.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 p-5 pl-4">
            {state.kind === 'loading' && (
              <p className="unduh-note flex items-center gap-2 py-6 text-sm">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Memuat snippet…
              </p>
            )}

            {state.kind === 'missing' && (
              <div className="py-2">
                <span className="unduh-glyph mb-4 flex size-13 items-center justify-center rounded-2xl">
                  <FileQuestion className="size-6" aria-hidden="true" />
                </span>
                <h2 className="unduh-title text-xl">Snippet tidak tersedia</h2>
                <p className="unduh-note mt-1.5 text-sm leading-relaxed">
                  Tautan ini sudah dicabut, snippet-nya dihapus pemiliknya, atau tautannya tidak
                  lengkap saat disalin.
                </p>
              </div>
            )}

            {state.kind === 'error' && (
              <div className="py-2">
                <h2 className="unduh-title text-xl">Tidak bisa memuat snippet</h2>
                <p className="unduh-note mt-1.5 text-sm leading-relaxed">
                  Periksa koneksi internet lalu coba lagi.
                </p>
                <button
                  type="button"
                  className="unduh-btn-tonal mt-4 inline-flex h-11 items-center justify-center rounded-2xl px-5 text-sm font-bold"
                  onClick={() => setAttempt((a) => a + 1)}
                >
                  Coba lagi
                </button>
              </div>
            )}

            {state.kind === 'ready' && (
              <div>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="unduh-meta text-xs">{state.info.language}</span>
                  <span aria-hidden="true" className="unduh-note text-xs">
                    ·
                  </span>
                  <span className="unduh-meta text-xs">
                    diperbarui{' '}
                    {parseTimestamp(state.info.updated_at).toLocaleString('id-ID', {
                      timeZone: 'Asia/Jakarta',
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  <button
                    type="button"
                    className="unduh-btn-tonal ml-auto inline-flex h-9 items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-bold"
                    onClick={() => void copy(state.info.code)}
                  >
                    {copied ? (
                      <Check className="size-4" aria-hidden="true" />
                    ) : (
                      <Copy className="size-4" aria-hidden="true" />
                    )}
                    {copied ? 'Tersalin' : 'Salin kode'}
                  </button>
                </div>
                {state.info.description && (
                  <p className="unduh-note mt-2.5 text-sm leading-relaxed">
                    {state.info.description}
                  </p>
                )}
                <div className="mt-3.5 overflow-hidden rounded-2xl bg-black/[0.04] p-3.5 dark:bg-white/[0.05]">
                  <CodeBlock code={state.info.code} language={state.info.language} />
                </div>
              </div>
            )}
          </div>
        </section>

        <p className="unduh-note mt-6 text-center text-xs leading-relaxed">
          Dibagikan lewat Taskify.
        </p>
      </div>
    </main>
  );
}
