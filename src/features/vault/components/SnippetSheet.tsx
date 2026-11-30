import {
  Check,
  Copy,
  Eye,
  FilePlus2,
  Globe,
  History,
  Link2,
  Lock,
  Pencil,
  RefreshCw,
  Star,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { askConfirm } from '@/components/ui/confirm-store';
import { Listbox } from '@/components/ui/Listbox';
import { Input, Label } from '@/components/ui/Input';
import { Sheet } from '@/components/ui/Sheet';
import { useSheetDirty } from '@/components/ui/sheet-dirty';
import { toast } from '@/components/ui/toast-store';
import { parseTimestamp } from '@/lib/date';
import { slugFormatError, snippetShareUrl } from '@/features/tempfiles/tempfile-utils';
import {
  checkSnippetSlug,
  getSnippetLink,
  listSnippetRevisions,
  restoreSnippetRevision,
  setSnippetLink,
  type SnippetLink,
  type SnippetRevision,
  type SnippetVisibility,
} from '../snippet-api';
import type { Snippet } from '@/db/schema';
import { LinksPanel } from '@/features/links/LinksPanel';
import { TagPicker } from '@/features/tags/TagPicker';
import { LANGUAGES, languageFromPath } from '@/lib/prism';
import { cn } from '@/lib/utils';
import { useSnippetFiles, useVaultActions } from '../vault-data';
import { CopySnippet } from './CopySnippet';

const MAX_FILES = 20;
const MAX_CODE = 262144;

/** Kode tampak memuat rahasia asli? Penjaga sebelum tautan dibuat publik/rahasia. */
function looksSecret(code: string): boolean {
  return /(api[_-]?key|secret|token|password|passwd|private[_-]?key)\s*[:=]\s*['"][^'"]{8,}['"]/i.test(
    code,
  );
}

const VISIBILITIES: {
  value: SnippetVisibility;
  label: string;
  hint: string;
  icon: typeof Lock;
}[] = [
  {
    value: 'private',
    label: 'Privat',
    hint: 'Hanya kamu. Tidak ada tautan.',
    icon: Lock,
  },
  {
    value: 'secret',
    label: 'Rahasia',
    hint: 'Hanya yang punya tautan token acak yang bisa membaca. Tidak terdaftar di mana pun.',
    icon: Link2,
  },
  {
    value: 'public',
    label: 'Publik',
    hint: 'Siapa pun bisa membuka lewat nama custom. Perubahan langsung terlihat.',
    icon: Globe,
  },
];

/** Visibilitas + tautan snippet: Privat / Rahasia (token) / Publik (slug). */
function VisibilitySection({ snippetId, codes }: { snippetId: string; codes: string[] }) {
  const [link, setLink] = useState<SnippetLink | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    getSnippetLink(snippetId)
      .then((l) => {
        if (!alive) return;
        setLink(l);
        setInput(l.slug ?? '');
        setLoaded(true);
      })
      .catch(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, [snippetId]);

  const guardSecret = async (): Promise<boolean> => {
    if (!codes.some(looksSecret)) return true;
    return askConfirm({
      title: 'Kode tampak berisi rahasia',
      description:
        'Ada kata seperti token, password, atau API key di kode ini. Pastikan tidak ada kunci asli sebelum membuat tautan.',
      confirmLabel: 'Tetap buat tautan',
      cancelLabel: 'Batal',
    });
  };

  const apply = async (next: SnippetLink) => {
    setLink(next);
    setInput(next.slug ?? '');
  };

  const choose = async (visibility: SnippetVisibility) => {
    if (!link || visibility === link.visibility || busy) return;
    if (visibility === 'private') {
      const ok = await askConfirm({
        title: 'Jadikan privat?',
        description: 'Tautan langsung berhenti bekerja untuk siapa pun yang sudah menerimanya.',
        confirmLabel: 'Jadikan privat',
      });
      if (!ok) return;
    } else if (!(await guardSecret())) return;
    if (visibility === 'public') {
      // Publik dipasang lewat form nama custom di bawah.
      document.getElementById('sn-slug')?.focus();
      return;
    }
    setBusy(true);
    try {
      await apply(await setSnippetLink(snippetId, visibility));
      toast(visibility === 'secret' ? 'Tautan rahasia dibuat' : 'Snippet dijadikan privat', {
        tone: 'success',
      });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan visibilitas.', {
        tone: 'danger',
      });
    } finally {
      setBusy(false);
    }
  };

  const saveSlug = async (e: FormEvent) => {
    e.preventDefault();
    const candidate = input.trim().toLowerCase();
    const formatError = slugFormatError(candidate);
    if (formatError) {
      setError(formatError);
      return;
    }
    if (!(await guardSecret())) return;
    setError(null);
    setBusy(true);
    try {
      const check = await checkSnippetSlug(candidate);
      if (!check.available) {
        if (check.error) {
          setError(check.error);
          return;
        }
        const suggestion = check.suggestion ?? `${candidate}-2`;
        const useSuggestion = await askConfirm({
          title: `Nama “${candidate}” sudah dipakai`,
          description: `Nama itu sudah digunakan snippet lain. Pakai “${suggestion}” sekarang, atau edit lagi namanya.`,
          confirmLabel: `Pakai ${suggestion}`,
          cancelLabel: 'Edit lagi',
        });
        if (!useSuggestion) {
          document.getElementById('sn-slug')?.focus();
          return;
        }
        await apply(await setSnippetLink(snippetId, 'public', suggestion));
        toast('Tautan publik disimpan', { tone: 'success' });
        return;
      }
      await apply(await setSnippetLink(snippetId, 'public', candidate));
      toast('Tautan publik disimpan', { tone: 'success' });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan tautan.', { tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  const regenerate = async () => {
    const ok = await askConfirm({
      title: 'Buat ulang token?',
      description: 'Tautan rahasia lama langsung berhenti bekerja. Bagikan tautan baru setelahnya.',
      confirmLabel: 'Buat ulang token',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await apply(await setSnippetLink(snippetId, 'secret', undefined, true));
      toast('Token baru dibuat', { tone: 'success' });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal membuat token.', { tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  const url = link?.slug
    ? snippetShareUrl(location.origin, link.slug)
    : link?.token
      ? snippetShareUrl(location.origin, link.token)
      : null;
  return (
    <section
      aria-labelledby="sn-visibility"
      className="space-y-3 rounded-2xl border border-line p-3.5"
    >
      <h3 id="sn-visibility" className="flex items-center gap-2 text-sm font-semibold">
        <Link2 className="size-4" aria-hidden="true" /> Visibilitas &amp; tautan
      </h3>
      {!loaded ? (
        <p className="text-xs text-muted">Memuat keadaan tautan…</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Visibilitas">
            {VISIBILITIES.map((v) => {
              const active = link?.visibility === v.value;
              return (
                <button
                  key={v.value}
                  type="button"
                  role="radio"
                  aria-checked={link?.visibility === v.value}
                  disabled={busy}
                  onClick={() => void choose(v.value)}
                  className={cn(
                    'flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-semibold',
                    active ? 'bg-gradient-vault text-white shadow' : 'bg-surface text-muted',
                  )}
                >
                  <v.icon className="size-3.5" aria-hidden="true" />
                  {v.label}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted">
            {VISIBILITIES.find((v) => v.value === (link?.visibility ?? 'private'))?.hint}
          </p>
          {url && (
            <div className="flex gap-2">
              <Input
                readOnly
                value={url}
                aria-label="Tautan snippet"
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 font-mono text-xs"
              />
              <Button
                variant="secondary"
                aria-label="Salin tautan"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(url)
                    .then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    })
                    .catch(() => toast('Tidak bisa menyalin otomatis.', { tone: 'danger' }));
                }}
              >
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </Button>
            </div>
          )}
          {link?.visibility === 'secret' && (
            <Button variant="ghost" disabled={busy} onClick={() => void regenerate()}>
              <RefreshCw /> Buat ulang token
            </Button>
          )}
          <form onSubmit={(e) => void saveSlug(e)} className="space-y-1.5">
            <Label htmlFor="sn-slug">Nama custom tautan publik</Label>
            <div className="flex gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <span className="shrink-0 text-xs text-muted">/snippet/</span>
                <Input
                  id="sn-slug"
                  value={input}
                  maxLength={60}
                  placeholder="mis. fetch-timeout"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  onChange={(e) => {
                    setInput(e.target.value);
                    setError(null);
                  }}
                  className="min-w-0 flex-1 font-mono text-xs"
                />
              </div>
              <Button
                type="submit"
                variant="secondary"
                disabled={busy || input.trim() === (link?.slug ?? '')}
                loading={busy}
              >
                {link?.visibility === 'public' ? 'Ganti' : 'Buat tautan publik'}
              </Button>
            </div>
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
          </form>
        </>
      )}
    </section>
  );
}

/** Riwayat revisi server: daftar snapshot + pulihkan. */
function RevisionsSection({
  snippetId,
  onRestored,
}: {
  snippetId: string;
  onRestored: () => void;
}) {
  const [revisions, setRevisions] = useState<SnippetRevision[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    listSnippetRevisions(snippetId)
      .then((r) => alive && setRevisions(r))
      .catch(() => alive && setRevisions([]));
    return () => {
      alive = false;
    };
  }, [snippetId]);

  if (!revisions || revisions.length === 0) return null;

  const restore = async (r: SnippetRevision) => {
    const ok = await askConfirm({
      title: 'Pulihkan revisi ini?',
      description: `Isi snippet kembali ke keadaan ${parseTimestamp(r.created_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. Keadaan sekarang tetap tercatat sebagai revisi.`,
      confirmLabel: 'Pulihkan',
    });
    if (!ok) return;
    setBusyId(r.id);
    try {
      await restoreSnippetRevision(snippetId, r.id);
      toast('Revisi dipulihkan', { tone: 'success' });
      onRestored();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal memulihkan revisi.', { tone: 'danger' });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-labelledby="sn-revisions"
      className="space-y-2 rounded-2xl border border-line p-3.5"
    >
      <h3 id="sn-revisions" className="flex items-center gap-2 text-sm font-semibold">
        <History className="size-4" aria-hidden="true" /> Riwayat revisi
      </h3>
      <ul className="space-y-1.5">
        {revisions.map((r, i) => (
          <li key={r.id} className="flex items-center gap-2 text-xs">
            <span className="min-w-0 flex-1 truncate">
              {parseTimestamp(r.created_at).toLocaleString('id-ID', {
                timeZone: 'Asia/Jakarta',
                day: 'numeric',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
              {' · '}
              {r.file_count} berkas
              {i === 0 && <span className="text-muted"> · terbaru</span>}
            </span>
            {i > 0 && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busyId !== null}
                loading={busyId === r.id}
                onClick={() => void restore(r)}
              >
                Pulihkan
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface FileDraft {
  key: string;
  id?: string;
  name: string;
  language: string;
  code: string;
  /** Bahasa dipilih manual — jangan ditebak ulang dari nama. */
  langTouched: boolean;
}

let draftSeq = 0;
const newDraft = (partial: Partial<FileDraft>): FileDraft => ({
  key: `f${++draftSeq}`,
  name: 'berkas.txt',
  language: 'plaintext',
  code: '',
  langTouched: false,
  ...partial,
});

/** Panel buat/ubah snippet. `snippet` undefined + open = snippet baru. */
export function SnippetSheet({
  open,
  loading,
  snippet,
  onClose,
  onCreated,
}: {
  open: boolean;
  /** Snippet sedang dibaca dari DB (mis. tepat setelah dibuat) → panel tetap terbuka */
  loading?: boolean;
  snippet?: Snippet;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={snippet ? 'Ubah snippet' : 'Snippet baru'} wide>
      {open && !loading && (
        <SnippetForm
          key={snippet?.id ?? 'new'}
          snippet={snippet}
          onClose={onClose}
          onCreated={onCreated}
        />
      )}
    </Sheet>
  );
}

function SnippetForm({
  snippet,
  onClose,
  onCreated,
}: {
  snippet?: Snippet;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const actions = useVaultActions();
  const { files: storedFiles, isLoading: filesLoading } = useSnippetFiles(snippet?.id ?? null);
  const [title, setTitle] = useState(snippet?.title ?? '');
  const [description, setDescription] = useState(snippet?.description ?? '');
  // Draf awal diturunkan dari DB; snippet lama tanpa baris berkas (belum
  // tersinkron) jatuh ke kolom lama sebagai satu berkas. Suntingan lokal
  // menimpa draf awal sampai sheet ditutup (key per snippet di induk).
  const baseFiles = useMemo<FileDraft[]>(() => {
    if (!snippet) return [newDraft({ name: 'snippet.ts', language: 'typescript' })];
    if (filesLoading) return [];
    return storedFiles.length > 0
      ? storedFiles.map((f) =>
          newDraft({
            id: f.id,
            name: f.name,
            language: f.language,
            code: f.code,
            langTouched: true,
          }),
        )
      : [
          newDraft({
            name: `snippet.${LANGUAGES.find((l) => l.value === snippet.language)?.ext[0] ?? 'txt'}`,
            language: snippet.language,
            code: snippet.code,
            langTouched: true,
          }),
        ];
  }, [snippet, filesLoading, storedFiles]);
  const [editedFiles, setEditedFiles] = useState<FileDraft[] | null>(null);
  const files = editedFiles ?? baseFiles;
  const setFiles = (next: FileDraft[] | ((prev: FileDraft[]) => FileDraft[])) =>
    setEditedFiles((prev) => (typeof next === 'function' ? next(prev ?? baseFiles) : next));
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'preview'>(snippet ? 'preview' : 'edit');
  const [saving, setSaving] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const initialSnapshot =
    savedSnapshot ??
    (snippet && !filesLoading
      ? JSON.stringify({
          title: snippet.title,
          description: snippet.description ?? '',
          files: baseFiles.map(({ id, name, language, code }) => ({
            id,
            name,
            language,
            code,
          })),
        })
      : null);

  const active = files.find((f) => f.key === activeKey) ?? files[0];
  const snapshot = useMemo(
    () =>
      JSON.stringify({
        title,
        description,
        files: files.map(({ id, name, language, code }) => ({ id, name, language, code })),
      }),
    [title, description, files],
  );
  const dirty = !snippet || (initialSnapshot !== null && snapshot !== initialSnapshot);
  useSheetDirty(
    snippet ? dirty : !!(title.trim() || description.trim() || files.some((f) => f.code.trim())),
  );

  const nameError = useMemo(() => {
    const seen = new Set<string>();
    for (const f of files) {
      const n = f.name.trim().toLowerCase();
      if (!n) return 'Nama berkas tidak boleh kosong';
      if (seen.has(n)) return `Nama berkas “${f.name.trim()}” dipakai dua kali`;
      seen.add(n);
      if (f.code.length > MAX_CODE) return `Berkas “${f.name.trim()}” melebihi 256 KB`;
    }
    return null;
  }, [files]);

  const patchFile = (key: string, patch: Partial<FileDraft>) =>
    setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));

  const addFile = () => {
    if (files.length >= MAX_FILES) return;
    const taken = new Set(files.map((f) => f.name.toLowerCase()));
    let n = files.length + 1;
    while (taken.has(`berkas-${n}.txt`)) n++;
    const f = newDraft({ name: `berkas-${n}.txt` });
    setFiles((fs) => [...fs, f]);
    setActiveKey(f.key);
    setMode('edit');
  };

  const removeFile = async (f: FileDraft) => {
    if (files.length <= 1) return;
    if (f.code.trim()) {
      const ok = await askConfirm({
        title: `Hapus berkas “${f.name}”?`,
        description: 'Berkas ini ikut terhapus saat snippet disimpan.',
        confirmLabel: 'Hapus berkas',
      });
      if (!ok) return;
    }
    setFiles((fs) => {
      const next = fs.filter((x) => x.key !== f.key);
      if (activeKey === f.key) setActiveKey(next[0]?.key ?? null);
      return next;
    });
  };

  const save = async () => {
    if (!title.trim()) return toast('Isi judul snippet', { tone: 'danger' });
    if (nameError) return toast(nameError, { tone: 'danger' });
    setSaving(true);
    try {
      const id = await actions.saveSnippet({
        id: snippet?.id,
        title,
        description,
        files: files.map(({ id, name, language, code }) => ({ id, name, language, code })),
      });
      setSavedSnapshot(snapshot);
      toast(snippet ? 'Snippet disimpan' : 'Snippet dibuat', { tone: 'success' });
      if (!snippet) onCreated(id);
      else setMode('preview');
    } finally {
      setSaving(false);
    }
  };

  // Tab = 2 spasi; Ctrl/⌘+S = simpan
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!active) return;
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: s, selectionEnd: end } = el;
      patchFile(active.key, { code: active.code.slice(0, s) + '  ' + active.code.slice(end) });
      requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  };

  if (snippet && filesLoading && initialSnapshot === null)
    return <p className="py-6 text-center text-sm text-muted">Memuat berkas…</p>;

  return (
    <div className="space-y-4">
      <div>
        <Label htmlFor="sn-title">Judul</Label>
        <Input
          id="sn-title"
          data-autofocus={snippet ? undefined : ''}
          value={title}
          maxLength={200}
          placeholder="mis. Fetch dengan timeout"
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      <div>
        <Label htmlFor="sn-desc">Deskripsi</Label>
        <Input
          id="sn-desc"
          value={description}
          placeholder="Kapan dipakai, catatan…"
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div className="overflow-hidden rounded-2xl glass">
        <div className="flex items-center gap-1 overflow-x-auto border-b border-line px-2 py-1.5">
          {files.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={active?.key === f.key}
              onClick={() => setActiveKey(f.key)}
              className={cn(
                'shrink-0 rounded-lg px-2.5 py-1 font-mono text-xs font-semibold whitespace-nowrap',
                active?.key === f.key ? 'bg-gradient-vault text-white shadow' : 'text-muted',
              )}
            >
              {f.name.trim() || '(tanpa nama)'}
            </button>
          ))}
          <button
            type="button"
            aria-label="Tambah berkas"
            disabled={files.length >= MAX_FILES}
            onClick={addFile}
            className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-surface disabled:opacity-40"
          >
            <FilePlus2 className="size-4" aria-hidden="true" />
          </button>
          <span className="ml-auto shrink-0 text-[11px] text-muted">{files.length} berkas</span>
        </div>

        {active && (
          <>
            <div className="grid gap-2 border-b border-line px-3 py-2 sm:grid-cols-[1fr_180px_auto]">
              <Input
                aria-label="Nama berkas"
                value={active.name}
                maxLength={120}
                placeholder="mis. main.ts"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => {
                  const name = e.target.value;
                  patchFile(active.key, {
                    name,
                    ...(active.langTouched ? {} : { language: languageFromPath(name) }),
                  });
                }}
                className="font-mono text-xs"
              />
              <Listbox
                aria-label="Bahasa berkas"
                value={active.language}
                onChange={(language) => patchFile(active.key, { language, langTouched: true })}
                options={LANGUAGES.map((l) => ({ value: l.value, label: l.label }))}
              />
              <Button
                variant="ghost"
                size="icon"
                aria-label="Hapus berkas ini"
                disabled={files.length <= 1}
                onClick={() => void removeFile(active)}
              >
                <Trash2 />
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2 border-b border-line px-2 py-1.5">
              <div className="flex rounded-lg bg-surface p-0.5" role="tablist">
                {(['edit', 'preview'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={mode === m}
                    onClick={() => setMode(m)}
                    className={cn(
                      'flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold',
                      mode === m ? 'bg-gradient-vault text-white shadow' : 'text-muted',
                    )}
                  >
                    {m === 'edit' ? <Pencil className="size-3.5" /> : <Eye className="size-3.5" />}
                    {m === 'edit' ? 'Ubah' : 'Lihat'}
                  </button>
                ))}
              </div>
              <span className="flex items-center gap-2 text-[11px] text-muted">
                {active.code ? active.code.split('\n').length : 0} baris
                {active.code && <CopySnippet code={active.code} />}
              </span>
            </div>
            {mode === 'edit' ? (
              <textarea
                value={active.code}
                onChange={(e) => patchFile(active.key, { code: e.target.value })}
                onKeyDown={onKeyDown}
                spellCheck={false}
                aria-label={`Kode ${active.name}`}
                placeholder={'// Tempel kode di sini\n// Pakai {{nama}} untuk variabel template'}
                className="block min-h-72 w-full resize-y bg-transparent px-4 py-3 font-mono text-[13px] leading-relaxed whitespace-pre outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-inset"
              />
            ) : (
              <div className="max-h-[50dvh] overflow-auto px-3 py-3">
                {active.code ? (
                  <CodeBlock code={active.code} language={active.language} />
                ) : (
                  <p className="text-sm text-muted">Belum ada kode.</p>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {nameError && (
        <p role="alert" className="text-xs text-danger">
          {nameError}
        </p>
      )}

      {snippet && <VisibilitySection snippetId={snippet.id} codes={files.map((f) => f.code)} />}
      {snippet && <RevisionsSection snippetId={snippet.id} onRestored={onClose} />}

      {snippet ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label>Tag</Label>
            <TagPicker type="snippet" entityId={snippet.id} />
          </div>
          <div>
            <Label>Tautan</Label>
            <LinksPanel type="snippet" id={snippet.id} />
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted">Tag & tautan tersedia setelah snippet disimpan.</p>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
        <span className="flex gap-1">
          {snippet && (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={snippet.is_favorite ? 'Hapus dari favorit' : 'Favoritkan'}
                onClick={() => void actions.toggleSnippetFavorite(snippet)}
              >
                <Star className={cn(snippet.is_favorite && 'fill-amber-400 text-amber-400')} />
              </Button>
              <Button
                variant="ghost"
                className="text-danger"
                onClick={() => {
                  void actions.removeSnippet(snippet.id);
                  onClose();
                }}
              >
                <Trash2 /> Hapus
              </Button>
            </>
          )}
        </span>
        <Button
          onClick={() => void save()}
          loading={saving}
          disabled={!dirty || !title.trim() || !!nameError}
        >
          Simpan
        </Button>
      </div>
    </div>
  );
}
