/**
 * Sintaks tambahan Taskify Notes/Jurnal yang tidak dikenal CommonMark/GFM:
 *
 *  - `==teks==`   → highlight (`<mark>`)
 *  - `++teks++`   → garis bawah (`<u>`)
 *  - `>> teks`    → rata tengah, `>>> teks` → rata kanan
 *
 * Sintaks ini dipakai aplikasi Android (port MIUI Notes, PR #19) dan disimpan apa adanya di
 * Markdown biasa. Tanpa plugin ini, catatan yang ditulis di HP tampil dengan penanda mentah
 * di webapp (dan sebaliknya) karena isinya tersinkron lewat PowerSync.
 *
 * Catatan: karena plugin berjalan SETELAH Markdown di-parse, yang diproses hanya node teks
 * (penanda lain seperti `**tebal**` sudah jadi node sendiri). Penanda yang tidak berpasangan
 * ("a == b", "C++") dibiarkan apa adanya — sama dengan parser Android.
 */

/** Bentuk node mdast yang dipakai di sini (cukup, tanpa menambah dependensi tipe). */
export interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hName?: string; hProperties?: Record<string, string> };
}

/**
 * `>> ` / `>>> ` HARUS di-escape sebelum parse: bagi CommonMark keduanya adalah blockquote
 * bersarang, sehingga penandanya hilang dari mdast (dan tampil sebagai kutipan, bukan rata).
 * Escape hanya di awal baris — "a >> b" di tengah kalimat tidak berubah — dan blok kode
 * dilewati. Jumlah baris tidak berubah supaya nomor baris checklist tetap akurat.
 */
export function escapeAlignPrefix(markdown: string): string {
  let fence: string | null = null;
  return markdown
    .split('\n')
    .map((line) => {
      const f = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line);
      if (f) {
        const ch = f[1]?.charAt(0) ?? '';
        if (fence === null) fence = ch;
        else if (ch === fence) fence = null;
        return line;
      }
      if (fence !== null) return line;
      return line.replace(
        /^([ \t]{0,3})(>>>|>>)([ \t]+)/,
        (_, indent: string, mark: string, gap: string) =>
          `${indent}${mark.replace(/>/g, '\\>')}${gap}`,
      );
    })
    .join('\n');
}

/** `==isi==` atau `++isi++`; isi tidak boleh kosong, mengandung penanda sama, atau baris baru. */
const INLINE = /==([^=\n]+)==|\+\+([^+\n]+)\+\+/g;

/** `>> ` / `>>> ` di awal paragraf (sama dengan `ALIGN_CENTER`/`ALIGN_RIGHT` di Android). */
const ALIGN = /^([ \t]{0,3})(>>>|>>)([ \t]+)/;

function splitText(value: string): MarkdownNode[] {
  const out: MarkdownNode[] = [];
  let last = 0;
  INLINE.lastIndex = 0;
  for (let m = INLINE.exec(value); m; m = INLINE.exec(value)) {
    if (m.index > last) out.push({ type: 'text', value: value.slice(last, m.index) });
    // Tipe `emphasis` hanya wadah; `hName` yang menentukan elemen akhirnya (<mark>/<u>).
    out.push({
      type: 'emphasis',
      children: [{ type: 'text', value: m[1] ?? m[2] ?? '' }],
      data: { hName: m[1] !== undefined ? 'mark' : 'u' },
    });
    last = m.index + m[0].length;
  }
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out.length > 0 ? out : [{ type: 'text', value }];
}

function walk(node: MarkdownNode) {
  if (!node.children) return;
  const next: MarkdownNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text' && child.value) next.push(...splitText(child.value));
    else {
      walk(child);
      next.push(child);
    }
  }
  node.children = next;
}

function alignParagraph(node: MarkdownNode) {
  if (node.type !== 'paragraph' || !node.children || node.children.length === 0) return;
  const first = node.children[0];
  if (!first || first.type !== 'text' || !first.value) return;
  const m = ALIGN.exec(first.value);
  if (!m) return;
  first.value = first.value.slice(m[0].length);
  node.data = {
    ...node.data,
    hProperties: {
      ...node.data?.hProperties,
      className: m[2] === '>>>' ? 'text-right' : 'text-center',
    },
  };
}

function alignAll(node: MarkdownNode) {
  alignParagraph(node);
  node.children?.forEach(alignAll);
}

/** Plugin remark: `remarkPlugins={[remarkGfm, remarkTaskify]}`. */
export function remarkTaskify() {
  return (tree: MarkdownNode) => {
    walk(tree);
    alignAll(tree);
  };
}
