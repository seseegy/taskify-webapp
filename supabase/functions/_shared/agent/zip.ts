// Membaca zip lewat potongan (range), tanpa pernah memuat seluruh berkas: zip project bisa 100 MB, memori fungsi
// tidak. Tanpa impor Deno.
//
// Isi zip tidak dipercaya. Semua angka di dalamnya diperiksa terhadap ukuran berkas, dan hasil dekompresi berhenti
// begitu melewati batas, berapa pun ukuran yang DIAKUI zip-nya (zip bom).
import { ToolError } from './tool.ts';

/** Baca `length` byte mulai `start`. */
export type RangeReader = (start: number, length: number) => Promise<Uint8Array>;

export interface ZipFile {
  path: string;
  size: number;
  /** Untuk membaca isinya; tidak dikirim ke agen. */
  method: number;
  encrypted: boolean;
  compressedSize: number;
  headerOffset: number;
}

const END_SIGNATURE = 0x06054b50;
const ENTRY_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_SIZE = 22;
const ENTRY_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const ZIP64_COUNT = 0xffff;
const ZIP64_SIZE = 0xffffffff;
/** Kira-kira 60 ribu berkas. */
export const MAX_DIRECTORY_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
/** Kolom tambahan di kepala berkas biasanya beberapa puluh byte; lebih dari ini dibaca ulang. */
const EXTRA_SLACK = 1024;

const broken = () =>
  new ToolError(
    'invalid_input',
    'Zip ini rusak atau bukan zip biasa, jadi isinya tidak bisa dibaca.',
  );
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export async function listZip(read: RangeReader, total: number): Promise<ZipFile[]> {
  if (total < END_SIZE) throw broken();
  const tailStart = Math.max(0, total - END_SIZE - MAX_COMMENT);
  const tail = await read(tailStart, total - tailStart);
  const t = view(tail);
  let end = tail.length - END_SIZE;
  // Komentar zip harus pas sampai akhir berkas, supaya tanda tangan palsu di dalam komentar tidak terpilih.
  while (
    end >= 0 &&
    !(
      t.getUint32(end, true) === END_SIGNATURE &&
      end + END_SIZE + t.getUint16(end + 20, true) === tail.length
    )
  )
    end--;
  if (end < 0) throw broken();

  const count = t.getUint16(end + 10, true);
  const size = t.getUint32(end + 12, true);
  const offset = t.getUint32(end + 16, true);
  if (count === ZIP64_COUNT || size === ZIP64_SIZE || offset === ZIP64_SIZE)
    throw new ToolError(
      'invalid_input',
      'Zip berformat ZIP64 belum bisa dibaca di sini. Unduh dengan get_version_download.',
    );
  if (size > MAX_DIRECTORY_BYTES)
    throw new ToolError(
      'invalid_input',
      'Zip ini memuat terlalu banyak berkas. Unduh dengan get_version_download.',
    );
  const start = tailStart + end - size;
  // Zip boleh diawali data lain (mis. zip yang bisa dijalankan): semua offset bergeser sejauh itu.
  const shift = start - offset;
  if (start < 0 || shift < 0) throw broken();
  const directory =
    start >= tailStart ? tail.subarray(start - tailStart, end) : await read(start, size);
  return parseDirectory(directory, count, shift, start);
}

function parseDirectory(bytes: Uint8Array, count: number, shift: number, limit: number): ZipFile[] {
  const d = view(bytes);
  const names = new TextDecoder();
  // Nama kembar: yang terakhir yang berlaku, sama dengan penampil zip di webapp.
  const files = new Map<string, ZipFile>();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + ENTRY_SIZE > bytes.length || d.getUint32(at, true) !== ENTRY_SIGNATURE) throw broken();
    const nameEnd = at + ENTRY_SIZE + d.getUint16(at + 28, true);
    const next = nameEnd + d.getUint16(at + 30, true) + d.getUint16(at + 32, true);
    if (next > bytes.length) throw broken();
    const path = names.decode(bytes.subarray(at + ENTRY_SIZE, nameEnd)).replaceAll('\\', '/');
    const file: ZipFile = {
      path,
      encrypted: (d.getUint16(at + 8, true) & 1) === 1,
      method: d.getUint16(at + 10, true),
      compressedSize: d.getUint32(at + 20, true),
      size: d.getUint32(at + 24, true),
      headerOffset: d.getUint32(at + 42, true) + shift,
    };
    if (file.headerOffset >= limit) throw broken();
    if (path !== '' && !path.endsWith('/')) files.set(path, file);
    at = next;
  }
  return [...files.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Isi satu berkas teks. */
export async function readZipText(
  read: RangeReader,
  total: number,
  file: ZipFile,
): Promise<string> {
  if (file.encrypted) throw new ToolError('invalid_input', 'Berkas ini dikunci dengan sandi zip.');
  if (file.size > MAX_FILE_BYTES || file.compressedSize > MAX_FILE_BYTES)
    throw new ToolError(
      'invalid_input',
      'Berkas ini lebih dari 2 MB. Unduh zip-nya dengan get_version_download.',
    );
  if (file.method !== 0 && file.method !== 8)
    throw new ToolError(
      'invalid_input',
      'Cara kompresi berkas ini belum didukung. Unduh dengan get_version_download.',
    );

  const take = async (length: number) => {
    if (file.headerOffset + LOCAL_SIZE > total) throw broken();
    return read(file.headerOffset, Math.min(length, total - file.headerOffset));
  };
  const nameLength = new TextEncoder().encode(file.path).length;
  let block = await take(LOCAL_SIZE + nameLength + EXTRA_SLACK + file.compressedSize);
  if (block.length < LOCAL_SIZE || view(block).getUint32(0, true) !== LOCAL_SIGNATURE)
    throw broken();
  const start = LOCAL_SIZE + view(block).getUint16(26, true) + view(block).getUint16(28, true);
  if (block.length < start + file.compressedSize) block = await take(start + file.compressedSize);
  const data = block.subarray(start, start + file.compressedSize);
  if (data.length !== file.compressedSize) throw broken();

  const plain = file.method === 0 ? data : await inflate(data, file.size);
  if (plain.length !== file.size) throw broken();
  const binary = () =>
    new ToolError(
      'invalid_input',
      'Berkas ini bukan teks UTF-8 (mungkin gambar atau berkas biner). Unduh dengan get_version_download.',
    );
  if (plain.includes(0)) throw binary();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    throw binary();
  }
}

/** Berhenti begitu hasilnya melewati ukuran yang tercatat, jadi zip bom tidak pernah mengembang di memori. */
async function inflate(data: Uint8Array, expected: number): Promise<Uint8Array> {
  const reader = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const out = new Uint8Array(expected);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return out.subarray(0, length);
      if (length + value.length > expected) throw broken();
      out.set(value, length);
      length += value.length;
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    throw broken();
  }
}
