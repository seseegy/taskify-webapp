import { Check, Copy, Eye, Link2, Pencil, Star, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { CodeBlock } from '@/components/ui/CodeBlock';
import { askConfirm } from '@/components/ui/confirm-store';
import { Listbox } from '@/components/ui/Listbox';
import { Input, Label } from '@/components/ui/Input';
import { Sheet } from '@/components/ui/Sheet';
import { useSheetDirty } from '@/components/ui/sheet-dirty';
import { toast } from '@/components/ui/toast-store';
import { slugFormatError, snippetShareUrl } from '@/features/tempfiles/tempfile-utils';
import {
  checkSnippetSlug,
  getSnippetPublic,
  revokeSnippetPublic,
  setSnippetPublic,
} from '../snippet-api';
import type { Snippet } from '@/db/schema';
import { LinksPanel } from '@/features/links/LinksPanel';
import { TagPicker } from '@/features/tags/TagPicker';
import { LANGUAGES } from '@/lib/prism';
import { cn } from '@/lib/utils';
import { useVaultActions } from '../vault-data';
import { CopySnippet } from './CopySnippet';

/** Tautan publik snippet: /snippet/<nama-custom>, bisa dicabut seketika. */
function PublicLinkSection({ snippetId }: { snippetId: string }) {
  const [slug, setSlug] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    getSnippetPublic(snippetId)
      .then((s) => {
        if (!alive) return;
        setSlug(s);
        setInput(s ?? '');
        setLoaded(true);
      })
      .catch(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, [snippetId]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const candidate = input.trim().toLowerCase();
    const formatError = slugFormatError(candidate);
    if (formatError) {
      setError(formatError);
      return;
    }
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
        setSlug(await setSnippetPublic(snippetId, suggestion));
        setInput(suggestion);
        toast('Tautan publik disimpan', { tone: 'success' });
        return;
      }
      setSlug(await setSnippetPublic(snippetId, candidate));
      toast('Tautan publik disimpan', { tone: 'success' });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal menyimpan tautan.', { tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    const ok = await askConfirm({
      title: 'Cabut tautan publik?',
      description: 'Tautan langsung berhenti bekerja untuk siapa pun yang sudah menerimanya.',
      confirmLabel: 'Cabut tautan',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await revokeSnippetPublic(snippetId);
      setSlug(null);
      setInput('');
      toast('Tautan publik dicabut', { tone: 'success' });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Gagal mencabut tautan.', { tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  const url = slug ? snippetShareUrl(location.origin, slug) : null;

  return (
    <section aria-labelledby="sn-public" className="space-y-2 rounded-2xl border border-line p-3.5">
      <h3 id="sn-public" className="flex items-center gap-2 text-sm font-semibold">
        <Link2 className="size-4" aria-hidden="true" /> Tautan publik
      </h3>
      {!loaded ? (
        <p className="text-xs text-muted">Memuat keadaan tautan…</p>
      ) : (
        <>
          {url && (
            <div className="flex gap-2">
              <Input
                readOnly
                value={url}
                aria-label="Tautan publik snippet"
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
                    .catch(() =>
                      toast('Tidak bisa menyalin otomatis.', { tone: 'danger' }),
                    );
                }}
              >
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </Button>
            </div>
          )}
          <form onSubmit={(e) => void save(e)} className="space-y-1.5">
            <Label htmlFor="sn-slug">Nama custom tautan</Label>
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
                disabled={busy || input.trim() === (slug ?? '')}
                loading={busy}
              >
                {slug ? 'Ganti' : 'Buat tautan'}
              </Button>
              {slug && (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void revoke()}>
                  Cabut
                </Button>
              )}
            </div>
            {error ? (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            ) : (
              <p className="text-xs text-muted">
                Siapa pun yang punya tautan bisa membaca snippet ini tanpa login. Perubahan kode
                langsung terlihat.
              </p>
            )}
          </form>
        </>
      )}
    </section>
  );
}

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
  const [title, setTitle] = useState(snippet?.title ?? '');
  const [language, setLanguage] = useState(snippet?.language ?? 'typescript');
  const [description, setDescription] = useState(snippet?.description ?? '');
  const [code, setCode] = useState(snippet?.code ?? '');
  const [mode, setMode] = useState<'edit' | 'preview'>(snippet ? 'preview' : 'edit');
  const [saving, setSaving] = useState(false);
  const dirty =
    !snippet ||
    title !== snippet.title ||
    language !== snippet.language ||
    code !== snippet.code ||
    (description || null) !== (snippet.description || null);
  // Snippet baru selalu "dirty" untuk tombol Simpan, tetapi hanya perlu konfirmasi tutup bila
  // sudah ada yang diketik.
  useSheetDirty(snippet ? dirty : !!(title.trim() || code.trim() || description.trim()));

  const save = async () => {
    if (!title.trim()) return toast('Isi judul snippet', { tone: 'danger' });
    setSaving(true);
    const id = await actions.saveSnippet({ id: snippet?.id, title, language, code, description });
    setSaving(false);
    toast(snippet ? 'Snippet disimpan' : 'Snippet dibuat', { tone: 'success' });
    if (!snippet) onCreated(id);
    else setMode('preview');
  };

  // Tab = 2 spasi; Ctrl/⌘+S = simpan
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const el = e.currentTarget;
      const { selectionStart: s, selectionEnd: end } = el;
      const next = code.slice(0, s) + '  ' + code.slice(end);
      setCode(next);
      requestAnimationFrame(() => el.setSelectionRange(s + 2, s + 2));
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void save();
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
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
          <Label htmlFor="sn-lang">Bahasa</Label>
          <Listbox
            id="sn-lang"
            value={language}
            onChange={setLanguage}
            options={LANGUAGES.map((l) => ({ value: l.value, label: l.label }))}
          />
        </div>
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
            {code.split('\n').length} baris
            {code && <CopySnippet code={code} />}
          </span>
        </div>
        {mode === 'edit' ? (
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            aria-label="Kode"
            placeholder={'// Tempel kode di sini\n// Pakai {{nama}} untuk variabel template'}
            className="block min-h-72 w-full resize-y bg-transparent px-4 py-3 font-mono text-[13px] leading-relaxed whitespace-pre outline-none placeholder:text-muted focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-inset"
          />
        ) : (
          <div className="max-h-[50dvh] overflow-auto px-3 py-3">
            {code ? (
              <CodeBlock code={code} language={language} />
            ) : (
              <p className="text-sm text-muted">Belum ada kode.</p>
            )}
          </div>
        )}
      </div>

      {snippet && <PublicLinkSection snippetId={snippet.id} />}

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
        <Button onClick={() => void save()} loading={saving} disabled={!dirty || !title.trim()}>
          Simpan
        </Button>
      </div>
    </div>
  );
}
