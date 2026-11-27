import { Download, FileQuestion, FolderArchive, Loader2, ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes } from '@/lib/bytes';
import { env } from '@/lib/env';
import { fetchPublicInfo, type PublicFileInfo } from './tempfile-api';
import { KindIcon } from './FileGlyph';
import { directDownloadUrl, expiryLabel, fileKind, isExecutableName } from './tempfile-utils';

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error' }
  | { kind: 'ready'; info: PublicFileInfo; checkedAt: number };

/**
 * Halaman unduh untuk penerima tautan Berkas publik (`/unduh/<token>`). Dibuka TANPA login.
 *
 * Halaman perantara (bukan langsung mengunduh) supaya penerima melihat nama & ukuran dulu, dan
 * supaya pratinjau tautan aplikasi chat (yang hanya mengambil HTML ini) tidak terhitung sebagai
 * unduhan. Unduhan sebenarnya = tautan biasa ke Edge Function, yang mengalihkan ke R2 dengan
 * `Content-Disposition: attachment`.
 *
 * Tampilan mengikuti bahasa visual APK Taskify (header modul Berkas + kartu IndexCard + aksen
 * cokelat modul Berkas), bukan kaca aurora web: penerima tautan umumnya datang dari APK, jadi
 * halaman ini terasa satu keluarga dengannya. Kelas `unduh-*` di styles/index.css.
 */
export function PublicFilePage({ token }: { token: string | null }) {
  // Token rusak/terpotong: langsung "tidak tersedia", tanpa bertanya ke server
  const [state, setState] = useState<State>(token ? { kind: 'loading' } : { kind: 'missing' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    document.title = 'Unduh berkas · Taskify';
    if (!token) return;
    const ctrl = new AbortController();
    fetchPublicInfo(token, ctrl.signal)
      .then((info) =>
        setState(info ? { kind: 'ready', info, checkedAt: Date.now() } : { kind: 'missing' }),
      )
      .catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setState({ kind: 'error' });
      });
    return () => ctrl.abort();
  }, [token, attempt]);

  return (
    <main className="unduh-page min-h-dvh">
      <div className="mx-auto w-full max-w-md px-5 pt-12 pb-12">
        <span className="unduh-tab inline-flex items-center gap-1.5 rounded-[10px] py-1.5 pr-3 pl-2.5 text-xs font-bold tracking-wide">
          <FolderArchive className="size-4" aria-hidden="true" />
          BERKAS
        </span>
        <h1 className="unduh-title mt-3.5 text-4xl leading-[42px]">Unduh berkas</h1>
        <p className="unduh-subtitle mt-0.5 text-base">Tautan unduh sementara</p>
        <div className="unduh-rule mt-3.5" aria-hidden="true" />

        <section
          aria-live="polite"
          className="unduh-card mt-6 flex animate-fade-up overflow-hidden"
        >
          <div className="unduh-accent-bar my-3.5 w-1.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1 p-5 pl-4">
            {state.kind === 'loading' && (
              <p className="unduh-note flex items-center gap-2 py-6 text-sm">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Memeriksa tautan…
              </p>
            )}

            {state.kind === 'missing' && (
              <div className="py-2">
                <span className="unduh-glyph mb-4 flex size-13 items-center justify-center rounded-2xl">
                  <FileQuestion className="size-6" aria-hidden="true" />
                </span>
                <h2 className="unduh-title text-xl">Berkas tidak tersedia</h2>
                <p className="unduh-note mt-1.5 text-sm leading-relaxed">
                  Tautan ini sudah kedaluwarsa, dicabut, berkasnya dihapus pemiliknya, atau
                  tautannya tidak lengkap saat disalin.
                </p>
              </div>
            )}

            {state.kind === 'error' && (
              <div className="py-2">
                <h2 className="unduh-title text-xl">Tidak bisa memeriksa tautan</h2>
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

            {state.kind === 'ready' && token && (
              <ReadyBody info={state.info} checkedAt={state.checkedAt} token={token} />
            )}
          </div>
        </section>

        <p className="unduh-note mt-6 text-center text-xs leading-relaxed">
          Dibagikan lewat Taskify. Buka berkas hanya bila kamu mempercayai pengirimnya.
        </p>
      </div>
    </main>
  );
}

function ReadyBody({
  info,
  checkedAt,
  token,
}: {
  info: PublicFileInfo;
  checkedAt: number;
  token: string;
}) {
  return (
    <div>
      <div className="flex items-center gap-3.5">
        <span
          aria-hidden="true"
          className="unduh-glyph flex size-13 shrink-0 items-center justify-center rounded-2xl"
        >
          <KindIcon kind={fileKind(info.mime_type, info.file_name)} className="size-6" />
        </span>
        <div className="min-w-0">
          <h2 className="text-[17px] leading-snug font-semibold break-words">{info.file_name}</h2>
          <dl className="unduh-meta mt-1 flex flex-wrap gap-x-1.5 text-xs">
            <div className="flex gap-1.5">
              <dt className="sr-only">Ukuran</dt>
              <dd>{formatBytes(info.size_bytes)}</dd>
            </div>
            <span aria-hidden="true">·</span>
            <div className="flex gap-1.5">
              <dt className="sr-only">Masa berlaku</dt>
              <dd>{expiryLabel(info.expires_at, checkedAt)}</dd>
            </div>
          </dl>
        </div>
      </div>
      <a
        href={directDownloadUrl(env.supabaseUrl, token)}
        rel="noreferrer noopener"
        className="unduh-btn mt-5 flex h-12.5 w-full items-center justify-center gap-2 rounded-2xl text-[15px] font-bold"
      >
        <Download className="size-5" aria-hidden="true" /> Unduh
      </a>
      {isExecutableName(info.file_name) && (
        <p className="unduh-warn mt-3.5 flex items-start gap-2.5 rounded-2xl p-3.5 text-xs leading-relaxed">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Ini berkas program yang bisa dijalankan. Jangan buka bila kamu tidak yakin isinya.
        </p>
      )}
    </div>
  );
}
