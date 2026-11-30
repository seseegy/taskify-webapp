import {
  Check,
  ChevronDown,
  ChevronUp,
  CodeXml,
  Copy,
  Download,
  FileQuestion,
  Globe,
  History,
  Link2,
  Loader2,
  X,
} from 'lucide-react';
import JSZip from 'jszip';
import { useEffect, useMemo, useState } from 'react';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { Markdown } from '@/components/ui/Markdown';
import { parseTimestamp } from '@/lib/date';
import { languageLabel } from '@/lib/prism';
import { fetchPublicSnippet, type PublicSnippetFile, type PublicSnippetInfo } from './snippet-api';

type State =
  | { kind: 'loading' }
  | { kind: 'missing' }
  | { kind: 'error' }
  | { kind: 'ready'; info: PublicSnippetInfo };

const fmtDate = (iso: string) =>
  parseTimestamp(iso).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const lineCount = (code: string) => (code ? code.replace(/\n$/, '').split('\n').length : 0);

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const zipName = (title: string) =>
  `${
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'snippet'
  }.zip`;

/** Judul-judul Markdown (## …) untuk daftar isi berkas README. */
function tocOf(code: string): { text: string; level: number }[] {
  const out: { text: string; level: number }[] = [];
  let inFence = false;
  for (const line of code.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push({ text: m[2]!.replace(/[*_`]/g, ''), level: m[1]!.length });
  }
  return out.slice(0, 40);
}

/**
 * Halaman snippet publik (`/snippet/<slug|token>`). Dibuka TANPA login, read-only.
 * Satu pemilik: tanpa info author, komentar, atau unsur multi-user. Tampilan mengikuti
 * konsep APK Taskify (mobile-first, palet Palette.kt), sama seperti mock yang disetujui.
 */
export function PublicSnippetPage({ slug }: { slug: string | null }) {
  const [state, setState] = useState<State>(slug ? { kind: 'loading' } : { kind: 'missing' });
  const [attempt, setAttempt] = useState(0);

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

  return (
    <main className="unduh-page snippet-page min-h-dvh">
      <div className="mx-auto w-full max-w-5xl px-5 pt-10 pb-28 sm:pb-12">
        <span className="unduh-tab inline-flex items-center gap-1.5 rounded-[10px] py-1.5 pr-3 pl-2.5 text-xs font-bold tracking-wide">
          <CodeXml className="size-4" aria-hidden="true" />
          VAULT KODE
        </span>
        <h1 className="unduh-title mt-3.5 text-4xl leading-[42px] break-words">
          {state.kind === 'ready' ? state.info.title : 'Snippet'}
        </h1>
        <p className="unduh-subtitle mt-0.5 text-base">Snippet kode &amp; arsip project</p>
        <div className="unduh-rule mt-3.5" aria-hidden="true" />

        <div aria-live="polite">
          {state.kind === 'loading' && (
            <p className="unduh-note mt-10 flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Memuat snippet…
            </p>
          )}
          {state.kind === 'missing' && (
            <section className="unduh-card mt-6 flex animate-fade-up overflow-hidden">
              <div className="unduh-accent-bar my-3.5 w-1.5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1 p-5 pl-4">
                <span className="unduh-glyph mb-4 flex size-13 items-center justify-center rounded-2xl">
                  <FileQuestion className="size-6" aria-hidden="true" />
                </span>
                <h2 className="unduh-title text-xl">Snippet tidak tersedia</h2>
                <p className="unduh-note mt-1.5 text-sm leading-relaxed">
                  Tautan ini sudah dicabut, snippet-nya dihapus pemiliknya, atau tautannya tidak
                  lengkap saat disalin.
                </p>
              </div>
            </section>
          )}
          {state.kind === 'error' && (
            <section className="unduh-card mt-6 flex animate-fade-up overflow-hidden">
              <div className="unduh-accent-bar my-3.5 w-1.5 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1 p-5 pl-4">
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
            </section>
          )}
          {state.kind === 'ready' && <ReadyBody info={state.info} />}
        </div>

        <p className="unduh-note mt-8 text-center text-xs leading-relaxed">
          Dibagikan lewat Taskify.
        </p>
      </div>
      {state.kind === 'ready' && <MobileShareBar />}
    </main>
  );
}

function ReadyBody({ info }: { info: PublicSnippetInfo }) {
  const [copied, setCopied] = useState<'link' | 'embed' | null>(null);
  const primaryLanguage = info.files[0]?.language ?? 'plaintext';
  const readmeIndex = info.files.findIndex((f) => f.language === 'markdown');
  const readme = readmeIndex >= 0 ? info.files[readmeIndex] : undefined;
  const toc = useMemo(() => (readme ? tocOf(readme.code) : []), [readme]);

  const copyText = async (text: string, what: 'link' | 'embed') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      // clipboard ditolak peramban: tautan tetap bisa disalin manual dari bilah alamat
    }
  };

  const downloadAll = async () => {
    const zip = new JSZip();
    for (const f of info.files) zip.file(f.name, f.code);
    downloadBlob(await zip.generateAsync({ type: 'blob' }), zipName(info.title));
  };

  return (
    <div className="mt-6 space-y-5">
      <div>
        {info.description && (
          <p className="unduh-note max-w-3xl text-sm leading-relaxed">{info.description}</p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="unduh-glyph inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold">
            {info.visibility === 'public' ? (
              <Globe className="size-3.5" aria-hidden="true" />
            ) : (
              <Link2 className="size-3.5" aria-hidden="true" />
            )}
            {info.visibility === 'public' ? 'Publik' : 'Rahasia'}
          </span>
          <span className="unduh-glyph rounded-full px-2.5 py-1 text-xs font-bold">
            {info.files.length} berkas
          </span>
          <span className="unduh-glyph rounded-full px-2.5 py-1 text-xs font-bold">
            {languageLabel(primaryLanguage)}
          </span>
          <span className="unduh-meta text-xs">diperbarui {fmtDate(info.updated_at)}</span>
        </div>
        <p className="unduh-note mt-2 text-xs">
          {info.visibility === 'public'
            ? 'Publik — siapa pun bisa membuka snippet ini.'
            : 'Rahasia — hanya yang punya tautan ini yang bisa membaca.'}
        </p>
        <div className="mt-4 hidden flex-wrap gap-2 sm:flex">
          <button
            type="button"
            className="unduh-btn inline-flex h-10 items-center justify-center gap-1.5 rounded-2xl px-4 text-sm font-bold"
            onClick={() => void copyText(location.href, 'link')}
          >
            {copied === 'link' ? <Check className="size-4" /> : <Link2 className="size-4" />}
            {copied === 'link' ? 'Tersalin' : 'Salin tautan'}
          </button>
          <button
            type="button"
            className="unduh-btn-tonal inline-flex h-10 items-center justify-center gap-1.5 rounded-2xl px-4 text-sm font-bold"
            onClick={() => void downloadAll()}
          >
            <Download className="size-4" aria-hidden="true" /> Unduh semua (.zip)
          </button>
          <button
            type="button"
            className="unduh-btn-tonal inline-flex h-10 items-center justify-center gap-1.5 rounded-2xl px-4 text-sm font-bold"
            onClick={() =>
              void copyText(
                `<iframe src="${location.href}" width="100%" height="480" loading="lazy"></iframe>`,
                'embed',
              )
            }
          >
            {copied === 'embed' ? <Check className="size-4" /> : <CodeXml className="size-4" />}
            {copied === 'embed' ? 'Tersalin' : 'Sematkan'}
          </button>
        </div>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[1fr_280px]">
        <div className="min-w-0 space-y-5">
          {info.files.map((f, i) => (
            <FileCard key={`${f.name}-${i}`} file={f} index={i} />
          ))}
        </div>
        <aside className="space-y-5">
          <section className="unduh-card p-5" aria-labelledby="sn-detail">
            <h2 id="sn-detail" className="unduh-title text-lg">
              Detail snippet
            </h2>
            <dl className="mt-3 space-y-2 text-sm">
              <DetailRow
                label="Visibilitas"
                value={info.visibility === 'public' ? 'Publik' : 'Rahasia'}
              />
              <DetailRow label="Berkas" value={String(info.files.length)} />
              <DetailRow label="Bahasa utama" value={languageLabel(primaryLanguage)} />
              <DetailRow label="Revisi" value={String(info.revision_count)} />
              <DetailRow label="Dibuat" value={fmtDate(info.created_at)} />
              <DetailRow label="Diperbarui" value={fmtDate(info.updated_at)} />
            </dl>
          </section>
          {toc.length > 0 && (
            <section className="unduh-card p-5" aria-labelledby="sn-toc">
              <h2 id="sn-toc" className="unduh-title text-lg">
                Daftar isi README
              </h2>
              <ul className="mt-3 space-y-1.5 text-sm">
                {toc.map((t, i) => (
                  <li key={i} style={{ paddingLeft: `${(t.level - 1) * 12}px` }}>
                    <a href={`#berkas-${readmeIndex}`} className="unduh-note hover:underline">
                      {t.text}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {info.revisions.length > 0 && (
            <section className="unduh-card p-5" aria-labelledby="sn-history">
              <h2 id="sn-history" className="unduh-title flex items-center gap-2 text-lg">
                <History className="size-4" aria-hidden="true" /> Riwayat revisi
              </h2>
              <ul className="mt-3 space-y-1.5 text-sm">
                {info.revisions.map((r, i) => (
                  <li key={i} className="flex items-baseline justify-between gap-2">
                    <span>{fmtDate(r.created_at)}</span>
                    <span className="unduh-meta text-xs">{r.file_count} berkas</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="unduh-note">{label}</dt>
      <dd className="text-right font-semibold">{value}</dd>
    </div>
  );
}

function FileCard({ file, index }: { file: PublicSnippetFile; index: number }) {
  const [open, setOpen] = useState(true);
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const isMarkdown = file.language === 'markdown';
  const [rendered, setRendered] = useState(isMarkdown);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(file.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard ditolak peramban: kode tetap bisa dipilih manual
    }
  };
  const download = () =>
    downloadBlob(new Blob([file.code], { type: 'text/plain;charset=utf-8' }), file.name);

  return (
    <section id={`berkas-${index}`} className="snippet-file overflow-hidden">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 px-5 pt-4">
        <h2 className="unduh-meta min-w-0 truncate text-sm font-bold">{file.name}</h2>
        <span className="unduh-meta text-xs">
          {languageLabel(file.language)} · {lineCount(file.code)} baris
        </span>
        <span className="ml-auto flex flex-wrap gap-1.5">
          {isMarkdown && (
            <button
              type="button"
              className="unduh-btn-tonal inline-flex h-8 items-center rounded-xl px-3 text-xs font-bold"
              onClick={() => setRendered((r) => !r)}
            >
              {rendered ? 'Lihat kode' : 'Render'}
            </button>
          )}
          <button
            type="button"
            className="unduh-btn-tonal inline-flex h-8 items-center rounded-xl px-3 text-xs font-bold"
            onClick={() => setRaw(true)}
          >
            Raw
          </button>
          <button
            type="button"
            className="unduh-btn-tonal inline-flex h-8 items-center gap-1 rounded-xl px-3 text-xs font-bold"
            onClick={() => void copy()}
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            {copied ? 'Tersalin' : 'Salin isi'}
          </button>
          <button
            type="button"
            className="unduh-btn-tonal inline-flex h-8 items-center gap-1 rounded-xl px-3 text-xs font-bold"
            onClick={download}
          >
            <Download className="size-3.5" aria-hidden="true" /> Unduh
          </button>
          <button
            type="button"
            aria-expanded={open}
            className="unduh-btn-tonal inline-flex h-8 items-center gap-1 rounded-xl px-3 text-xs font-bold"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            {open ? 'Lipat' : 'Buka'}
          </button>
        </span>
      </header>
      {open &&
        (rendered && isMarkdown ? (
          <div className="px-5 py-4">
            <Markdown>{file.code}</Markdown>
          </div>
        ) : (
          <div className="snippet-code m-4 mt-3 overflow-hidden p-3.5">
            <CodeBlock code={file.code} language={file.language} />
          </div>
        ))}
      {raw && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={`Raw ${file.name}`}
          onClick={() => setRaw(false)}
        >
          <div
            className="snippet-raw flex max-h-[85dvh] w-full max-w-3xl flex-col p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2">
              <h3 className="unduh-meta min-w-0 flex-1 truncate text-sm font-bold">{file.name}</h3>
              <button
                type="button"
                className="unduh-btn-tonal inline-flex h-8 items-center gap-1 rounded-xl px-3 text-xs font-bold"
                onClick={() => void copy()}
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copied ? 'Tersalin' : 'Salin isi'}
              </button>
              <button
                type="button"
                className="unduh-btn-tonal inline-flex h-8 items-center gap-1 rounded-xl px-3 text-xs font-bold"
                onClick={download}
              >
                <Download className="size-3.5" aria-hidden="true" /> Unduh
              </button>
              <button
                type="button"
                aria-label="Tutup"
                className="unduh-btn-tonal inline-flex size-8 items-center justify-center rounded-xl"
                onClick={() => setRaw(false)}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            <pre className="mt-3 overflow-auto font-mono text-xs leading-relaxed whitespace-pre">
              {file.code}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
}

/** Bilah bawah mobile: satu aksi bagikan, sheet-nya pun hanya Salin tautan. */
function MobileShareBar() {
  const [sheet, setSheet] = useState(false);
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
        setSheet(false);
      }, 900);
    } catch {
      // clipboard ditolak peramban: tautan tetap bisa disalin manual dari bilah alamat
    }
  };

  return (
    <>
      <div className="snippet-bottombar fixed inset-x-0 bottom-0 z-40 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:hidden">
        <button
          type="button"
          className="unduh-btn flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-sm font-bold"
          onClick={() => setSheet(true)}
        >
          <Link2 className="size-4" aria-hidden="true" /> Salin tautan
        </button>
      </div>
      {sheet && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-black/50 sm:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Bagikan snippet"
          onClick={() => setSheet(false)}
        >
          <div
            className="snippet-sheet w-full p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="unduh-title text-lg">Bagikan snippet</h2>
            <button
              type="button"
              className="unduh-btn mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-sm font-bold"
              onClick={() => void copy()}
            >
              {copied ? <Check className="size-4" /> : <Link2 className="size-4" />}
              {copied ? 'Tersalin' : 'Salin tautan'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
