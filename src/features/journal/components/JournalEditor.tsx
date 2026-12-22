import { ArrowLeft, Pin, PinOff, RotateCcw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { MarkdownEditor } from '@/components/ui/MarkdownEditor';
import { SaveIndicator, type SaveState } from '@/components/ui/SaveIndicator';
import { toast } from '@/components/ui/toast-store';
import type { JournalEntry } from '@/db/schema';
import { formatLocalDate, type LocalDate } from '@/lib/date';
import { wordCount } from '@/lib/markdown';
import { AttachmentList } from '@/features/attachments/AttachmentList';
import { LinksPanel } from '@/features/links/LinksPanel';
import { LockToggle } from '@/features/sandi/components/LockToggle';
import type { LockedPayload } from '@/features/sandi/crypto';
import { clearUnsavedLocked, stashUnsavedLocked, useLockedActions } from '@/features/sandi/locked';
import { TagPicker } from '@/features/tags/TagPicker';
import { useJournalActions, type JournalPatch } from '../journal-actions';
import { MoodPicker } from './MoodPicker';

interface Props {
  /** Catatan yang sudah ada, atau undefined untuk draf baru */
  entry?: JournalEntry;
  draftDate: LocalDate;
  /** Isi awal draf baru (mis. templat refleksi) */
  draftTitle?: string;
  draftContent?: string;
  onCreated: (id: string) => void;
  onBack: () => void;
  /**
   * Entri TERKUNCI yang sudah dibuka di `VaultGate`: DEK untuk menyimpan, dan isi + mood hasil
   * dekripsi sebagai nilai awal (kolom teks biasa baris terkunci selalu kosong).
   */
  locked?: { dek: CryptoKey; payload: LockedPayload; restored?: boolean };
}

const DEBOUNCE_MS = 700;

const PROMPTS = [
  'Apa yang paling kamu syukuri hari ini?',
  'Apa yang berjalan baik hari ini, dan apa yang ingin diperbaiki?',
  'Satu hal kecil yang membuatmu tersenyum hari ini…',
  'Apa yang sedang ada di pikiranmu?',
  'Apa pelajaran dari hari ini?',
];

/**
 * Editor jurnal dengan simpan otomatis.
 * - Draf baru baru dibuat di DB saat ada isi pertama (tidak meninggalkan catatan kosong).
 * - Teks disimpan setelah berhenti mengetik 0,7 dtk; mood/tanggal/pin langsung.
 * - Perubahan tertunda disimpan saat editor ditutup, aplikasi di-background, atau tab ditutup.
 * - Jika simpan gagal, perubahan dikembalikan ke antrean (tidak hilang) dan bisa dicoba lagi.
 * State lokal adalah sumber kebenaran selama mengedit (data sync tidak menimpa ketikan).
 */
export function JournalEditor({
  entry,
  draftDate,
  draftTitle,
  draftContent,
  onCreated,
  onBack,
  locked,
}: Props) {
  const actions = useJournalActions();
  const lockedActions = useLockedActions('journal_entries');
  const [title, setTitle] = useState(entry?.title ?? draftTitle ?? '');
  const [content, setContent] = useState(
    locked?.payload.content ?? entry?.content ?? draftContent ?? '',
  );
  const [mood, setMood] = useState<number | null>(
    locked ? locked.payload.mood : (entry?.mood ?? null),
  );
  const lockedDek = locked?.dek ?? null;
  /**
   * Isi + mood TERAKHIR yang dienkripsi. Ciphertext selalu memuat keduanya, jadi perubahan salah
   * satunya digabung dengan nilai ini — bukan dengan `latestRef`, yang baru diperbarui setelah
   * render (ganti mood menyimpan seketika, sebelum render itu).
   */
  const lockedRef = useRef<LockedPayload>(locked?.payload ?? { content: '', mood: null });
  const [date, setDate] = useState<LocalDate>(entry?.entry_date ?? draftDate);
  const [pinned, setPinned] = useState(entry?.is_pinned === 1);
  const [state, setState] = useState<SaveState>(entry ? 'saved' : 'idle');
  const [prompt] = useState(() => PROMPTS[Math.floor(Math.random() * PROMPTS.length)]!);

  const [savedId, setSavedId] = useState<string | null>(entry?.id ?? null);
  const idRef = useRef<string | null>(entry?.id ?? null);
  const pendingRef = useRef<JournalPatch>({});
  const latestRef = useRef({ title, content, mood, date, pinned });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  /** Ciphertext yang menjadi dasar isi editor (dibuka / disimpan terakhir) — dasar ketikan tertunda. */
  const lastEncRef = useRef<string | null>(entry?.enc ?? null);
  const onCreatedRef = useRef(onCreated);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    latestRef.current = { title, content, mood, date, pinned };
  }, [title, content, mood, date, pinned]);
  useEffect(() => {
    onCreatedRef.current = onCreated;
  }, [onCreated]);

  const flush = useCallback(
    function flushNow(): Promise<void> {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      const patch = pendingRef.current;
      pendingRef.current = {};
      if (Object.keys(patch).length === 0) return chainRef.current;

      // Serialkan penyimpanan agar create selalu selesai sebelum update berikutnya.
      // Langkah ini TIDAK boleh reject: promise yang reject akan membuat semua `.then`
      // berikutnya dilewati → simpan otomatis berhenti diam-diam.
      chainRef.current = chainRef.current.then(async () => {
        setState('saving');
        try {
          if (!idRef.current) {
            const v = latestRef.current;
            if (!v.title.trim() && !v.content.trim() && v.mood === null) {
              setState('idle');
              return;
            }
            idRef.current = await actions.create({
              entry_date: v.date,
              title: v.title,
              content: v.content,
              mood: v.mood,
              is_pinned: v.pinned ? 1 : 0,
            });
            setSavedId(idRef.current);
            onCreatedRef.current(idRef.current);
          } else if (lockedDek && ('content' in patch || 'mood' in patch)) {
            // Terkunci: isi & mood HANYA ditulis sebagai ciphertext; judul/tanggal/pin biasa dan
            // ditulis LEBIH DULU, supaya isi yang gagal (brankas keburu terkunci) tidak menyeretnya.
            const { content: text, mood: m, ...rest } = patch;
            const next: LockedPayload = {
              content: text ?? lockedRef.current.content,
              mood: 'mood' in patch ? (m ?? null) : lockedRef.current.mood,
            };
            if (Object.keys(rest).length) await actions.update(idRef.current, rest);
            lastEncRef.current = await lockedActions.save(lockedDek, idRef.current, next);
            lockedRef.current = next;
            clearUnsavedLocked('journal_entries', idRef.current);
          } else {
            await actions.update(idRef.current, patch);
          }
          setState(Object.keys(pendingRef.current).length ? 'pending' : 'saved');
        } catch (err) {
          // Kembalikan perubahan ke antrean; perubahan yang lebih baru tetap menang.
          pendingRef.current = { ...patch, ...pendingRef.current };
          setState('error');
          console.error('[jurnal] gagal menyimpan', err);
          // Terkunci & brankas keburu dikunci: simpan ketikan di memori tab, dikembalikan saat dibuka.
          if (lockedDek && idRef.current && ('content' in patch || 'mood' in patch)) {
            stashUnsavedLocked(
              'journal_entries',
              idRef.current,
              { content: latestRef.current.content, mood: latestRef.current.mood },
              lastEncRef.current,
            );
            if (!mountedRef.current) {
              toast(
                'Perubahan jurnal terkunci belum tersimpan. Buka brankas Sandi lalu buka entri ini lagi untuk menyimpannya.',
                {
                  tone: 'danger',
                  duration: 10_000,
                },
              );
              return;
            }
          }
          // Editor sudah ditutup → indikator tidak terlihat, beri tahu lewat toast.
          if (!mountedRef.current) {
            toast('Gagal menyimpan catatan jurnal', {
              tone: 'danger',
              duration: 10_000,
              action: { label: 'Coba lagi', onClick: () => flushNow() },
            });
          }
        }
      });
      return chainRef.current;
    },
    [actions, lockedActions, lockedDek],
  );

  // Ketikan yang dikembalikan setelah brankas sempat terkunci → simpan sekali saat editor terbuka.
  const restoreRef = useRef(locked?.restored === true);
  useEffect(() => {
    if (!restoreRef.current) return;
    restoreRef.current = false;
    const { content: c, mood: m } = latestRef.current;
    pendingRef.current = { ...pendingRef.current, content: c, mood: m };
    void flush();
  }, [flush]);

  /** Selama mengunci / melepas kunci, ketikan & mood baru ditahan (tidak boleh jatuh ke format lain). */
  const switchingRef = useRef(false);
  const switching = async (run: () => Promise<void>) => {
    switchingRef.current = true;
    try {
      await run();
    } catch (err) {
      switchingRef.current = false;
      throw err;
    }
    // Berhasil: editor ini segera diganti (baris kini terkunci / tidak terkunci). Sampai saat itu
    // ketikan & mood tetap ditahan, dan isi/mood tertunda dibuang — keduanya sudah ikut tersimpan
    // saat mengunci/melepas kunci; menyimpannya lagi lewat editor lama memakai format yang salah.
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const pending = { ...pendingRef.current };
    delete pending.content;
    delete pending.mood;
    pendingRef.current = pending;
  };

  const queue = (patch: JournalPatch, immediate = false) => {
    pendingRef.current = { ...pendingRef.current, ...patch };
    setState('pending');
    if (timerRef.current) clearTimeout(timerRef.current);
    if (immediate) void flush();
    else timerRef.current = setTimeout(() => void flush(), DEBOUNCE_MS);
  };

  // Simpan sisa perubahan saat editor ditutup / pindah catatan
  useEffect(() => () => void flush(), [flush]);

  // PWA di HP sering ditutup/di-background tanpa unmount → simpan ketikan dalam jeda debounce
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    const onPageHide = () => void flush();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [flush]);

  const removed = entry?.deleted_at != null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="icon"
          variant="ghost"
          aria-label="Kembali ke daftar"
          onClick={onBack}
          className="lg:hidden"
        >
          <ArrowLeft />
        </Button>
        <input
          type="date"
          aria-label="Tanggal"
          value={date}
          onChange={(e) => {
            if (!e.target.value) return;
            setDate(e.target.value);
            queue({ entry_date: e.target.value }, true);
          }}
          className="h-9 rounded-xl px-3 text-sm font-semibold glass outline-none"
        />
        <span className="hidden text-sm font-semibold text-muted capitalize sm:inline">
          {formatLocalDate(date, 'EEEE')}
        </span>
        <span className="flex-1" />
        <SaveIndicator state={state} onRetry={() => void flush()} />
        <Button
          size="icon"
          variant="ghost"
          aria-label={pinned ? 'Lepas sematan' : 'Sematkan'}
          aria-pressed={pinned}
          onClick={() => {
            setPinned(!pinned);
            queue({ is_pinned: pinned ? 0 : 1 }, true);
          }}
          className={pinned ? 'text-primary' : undefined}
        >
          {pinned ? <PinOff /> : <Pin />}
        </Button>
        {savedId && !removed && (
          <LockToggle
            locked={lockedDek !== null}
            noun="entri jurnal"
            onLock={(dek) =>
              switching(async () => {
                await flush();
                const { content: c, mood: m } = latestRef.current;
                await lockedActions.lock(dek, savedId, { content: c, mood: m });
              })
            }
            onUnlock={() =>
              switching(async () => {
                await flush();
                const { content: c, mood: m } = latestRef.current;
                await lockedActions.unlock(savedId, { content: c, mood: m });
              })
            }
          />
        )}
        {savedId && !removed && (
          <Button
            size="icon"
            variant="ghost"
            aria-label="Hapus catatan"
            className="text-danger"
            onClick={() => {
              void flush().then(() => actions.remove(savedId));
              onBack();
            }}
          >
            <Trash2 />
          </Button>
        )}
      </div>

      {removed && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-warning/10 px-3 py-2 text-sm text-warning">
          Catatan ini ada di Sampah.
          <Button size="sm" variant="secondary" onClick={() => void actions.restore(entry!.id)}>
            <RotateCcw /> Pulihkan
          </Button>
        </div>
      )}

      <Input
        value={title}
        placeholder="Judul (opsional)"
        aria-label="Judul"
        maxLength={200}
        onChange={(e) => {
          setTitle(e.target.value);
          queue({ title: e.target.value });
        }}
        className="h-12 border-transparent bg-transparent px-1 text-xl font-semibold shadow-none backdrop-blur-none focus:ring-0"
      />

      <div>
        <p className="mb-2 text-xs font-semibold text-muted">Perasaanmu</p>
        <MoodPicker
          value={mood}
          onChange={(m) => {
            if (switchingRef.current) return;
            setMood(m);
            queue({ mood: m }, true);
          }}
        />
      </div>

      <MarkdownEditor
        gradient="bg-gradient-journal"
        ariaLabel="Isi jurnal"
        value={content}
        placeholder={`${prompt}\n\nMendukung Markdown: **tebal**, _miring_, - daftar, - [ ] checklist`}
        onChange={(v) => {
          if (switchingRef.current) return;
          setContent(v);
          queue({ content: v });
        }}
      />
      <p className="text-right text-xs text-muted">{wordCount(content)} kata</p>

      {savedId ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-semibold text-muted">Tag</p>
            <TagPicker type="journal_entry" entityId={savedId} />
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold text-muted">Tautan</p>
            <LinksPanel type="journal_entry" id={savedId} />
          </div>
          <div className="sm:col-span-2">
            <p className="mb-2 text-xs font-semibold text-muted">Foto & lampiran</p>
            <AttachmentList type="journal_entry" id={savedId} label="Foto" />
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted">Tag & tautan tersedia setelah catatan tersimpan.</p>
      )}
    </div>
  );
}
