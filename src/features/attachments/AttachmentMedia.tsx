import { FileAudio, FileText, Paperclip } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Attachment } from '@/db/schema';
import { useAttachment } from './attachment-actions';
import { useFileBlob } from './useFileBlob';

const isImage = (a: Attachment | null) => a?.mime_type?.startsWith('image/') ?? false;
const isAudio = (a: Attachment | null) => a?.mime_type?.startsWith('audio/') ?? false;

/** Chip netral saat lampiran belum tersinkron/bukan media yang bisa ditampilkan. */
function Chip({ icon: Icon, children }: { icon: typeof Paperclip; children: string }) {
  return (
    <span className="my-2 inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs text-muted glass">
      <Icon className="size-4 shrink-0" />
      <span className="break-all">{children}</span>
    </span>
  );
}

/**
 * `![alt](attachment:<id>)` — gambar dari tabel `attachments`.
 * Baris lampiran dibaca lewat PowerSync; isi file dari Cache Storage/R2 (`useFileBlob`).
 */
export function AttachmentImage({ id, alt }: { id: string; alt?: string }) {
  const att = useAttachment(id);
  const { url } = useFileBlob(att, isImage(att));
  if (url) {
    return (
      <img
        src={url}
        alt={alt || att?.file_name || ''}
        className="my-3 max-h-96 rounded-xl"
        loading="lazy"
      />
    );
  }
  // Belum ada (menunggu unggahan/sinkron) atau ternyata bukan gambar.
  return <Chip icon={Paperclip}>{att?.file_name ?? 'Lampiran'}</Chip>;
}

/**
 * `[label](attachment:<id>)` — rekaman suara diputar langsung (paritas tombol "Putar rekaman"
 * di Android); lampiran lain menjadi tautan unduh. Tanpa ini tautan `attachment:` mati.
 */
export function AttachmentLink({ id, children }: { id: string; children: ReactNode }) {
  const att = useAttachment(id);
  const { url } = useFileBlob(att, isAudio(att));
  if (att && isAudio(att) && url) {
    return (
      <span className="my-2 flex flex-col gap-1">
        <span className="flex items-center gap-2 text-xs font-semibold text-muted">
          <FileAudio className="size-4 shrink-0" />
          <span className="break-all">{att.file_name}</span>
        </span>
        <audio controls src={url} className="w-full max-w-md" />
      </span>
    );
  }
  if (url) {
    return (
      <a
        href={url}
        download={att?.file_name}
        className="font-semibold text-primary underline decoration-primary/40 underline-offset-2"
      >
        {children}
      </a>
    );
  }
  return <Chip icon={FileText}>{att?.file_name ?? 'Lampiran'}</Chip>;
}
