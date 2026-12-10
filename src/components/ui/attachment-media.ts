import { createContext, useContext, type ComponentType, type ReactNode } from 'react';

/**
 * Cara Markdown menampilkan lampiran (`attachment:<id>`) tanpa bergantung pada PowerSync/DB.
 *
 * `Markdown` dipakai juga di halaman publik (snippet) yang tidak punya basis data, jadi
 * resolver-nya disuntik dari atas: AppShell memasang versi yang membaca tabel `attachments`,
 * halaman publik tidak memasang apa pun dan otomatis mendapat placeholder yang jujur.
 */
export interface AttachmentMedia {
  /** Gambar dari lampiran (`![alt](attachment:<id>)`). */
  Image: ComponentType<{ id: string; alt?: string }>;
  /** Tautan lampiran (`[label](attachment:<id>)`) — rekaman suara diputar langsung. */
  Link: ComponentType<{ id: string; children: ReactNode }>;
}

const AttachmentMediaContext = createContext<AttachmentMedia | null>(null);

export const AttachmentMediaProvider = AttachmentMediaContext.Provider;

export const useAttachmentMedia = () => useContext(AttachmentMediaContext);

/** `attachment:<id>` → id; null bila bukan lampiran. */
export const attachmentIdOf = (url: string | undefined): string | null => {
  if (!url?.startsWith('attachment:')) return null;
  const id = url.slice('attachment:'.length);
  return id.length > 0 ? id : null;
};
