import { describe, expect, it } from 'vitest';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { remarkTaskify, escapeAlignPrefix, type MarkdownNode } from './markdown-taskify';

/**
 * Tes memakai parser Markdown sungguhan (unified + remark-parse) supaya yang diuji adalah
 * perilaku plugin di pohon mdast, bukan sekadar regex. Sintaks ini ditulis aplikasi Android
 * (PR #19) dan tersinkron lewat PowerSync — webapp harus menampilkannya sama.
 */
const tree = (md: string) => {
  const processor = unified().use(remarkParse).use(remarkTaskify);
  return processor.runSync(processor.parse(escapeAlignPrefix(md))) as MarkdownNode;
};

const names = (node: MarkdownNode): string[] =>
  (node.children ?? []).flatMap((c) => [c.data?.hName ?? c.type, ...names(c)]);

/** Paragraf pertama (tes di bawah selalu memakai satu paragraf). */
const para = (node: MarkdownNode): MarkdownNode => node.children![0]!;

describe('remarkTaskify', () => {
  it('==teks== menjadi <mark>, ++teks++ menjadi <u>', () => {
    const root = tree('Ini ==penting== dan ++ditegaskan++.');
    expect(names(root)).toEqual(expect.arrayContaining(['mark', 'u']));
    expect(JSON.stringify(root)).not.toContain('==');
    expect(JSON.stringify(root)).not.toContain('++');
  });

  it('teks di sekitar penanda tidak hilang', () => {
    const root = tree('awal ==sorot== tengah ++garis++ akhir');
    const text = JSON.stringify(root);
    for (const word of ['awal', 'sorot', 'tengah', 'garis', 'akhir']) {
      expect(text).toContain(word);
    }
  });

  it('penanda tidak berpasangan dibiarkan (paritas parser Android)', () => {
    for (const md of ['a == b', 'C++', 'harga ++ naik', '==']) {
      expect(JSON.stringify(tree(md))).toContain(md.replace(/"/g, ''));
    }
  });

  it('penanda tidak boleh melintasi baris atau berisi penanda sama', () => {
    expect(names(tree('==a\nb=='))).not.toContain('mark');
    expect(names(tree('==a=b=='))).not.toContain('mark');
  });

  it('>> teks & >>> teks meratakan paragraf (class Tailwind)', () => {
    const center = tree('>> di tengah');
    const right = tree('>>> di kanan');
    expect(para(center).data?.hProperties).toEqual({ className: 'text-center' });
    expect(para(right).data?.hProperties).toEqual({ className: 'text-right' });
    // Penandanya sendiri sudah dibuang dari isi paragraf.
    expect(JSON.stringify(center)).not.toContain('>>');
    expect(JSON.stringify(right)).not.toContain('>>>');
    expect(JSON.stringify(right)).toContain('di kanan');
  });

  it('penanda inline di baris rata tetap diproses', () => {
    const root = tree('>> ==penting==');
    expect(names(root)).toContain('mark');
    expect(para(root).data?.hProperties).toEqual({ className: 'text-center' });
  });

  it('kode inline & blok kode tidak tersentuh', () => {
    const inline = tree('pakai `a == b`');
    expect(names(inline)).not.toContain('mark');

    const block = tree('```\nx == y\n```');
    expect(names(block)).not.toContain('mark');
    expect(JSON.stringify(block)).toContain('x == y');
  });

  it('"a >> b" di tengah baris bukan perataan', () => {
    const root = tree('nilai a >> b');
    expect(para(root).data?.hProperties).toBeUndefined();
    expect(JSON.stringify(root)).toContain('>>');
  });

  it('teks biasa tidak berubah', () => {
    expect(names(tree('halo dunia'))).toEqual(['paragraph', 'text']);
  });
});

describe('escapeAlignPrefix', () => {
  it('hanya meng-escape penanda di awal baris', () => {
    expect(escapeAlignPrefix('>> tengah')).toBe('\\>\\> tengah');
    expect(escapeAlignPrefix('>>> kanan')).toBe('\\>\\>\\> kanan');
    expect(escapeAlignPrefix('  >> menjorok')).toBe('  \\>\\> menjorok');
    expect(escapeAlignPrefix('nilai a >> b')).toBe('nilai a >> b');
    expect(escapeAlignPrefix('> > kutipan bersarang')).toBe('> > kutipan bersarang');
  });

  it('blok kode tidak disentuh & jumlah baris tetap', () => {
    const md = '```\n>> isi kode\n```\n>> tengah';
    expect(escapeAlignPrefix(md)).toBe('```\n>> isi kode\n```\n\\>\\> tengah');
    expect(escapeAlignPrefix(md).split('\n').length).toBe(md.split('\n').length);
  });

  it('">> " tanpa teks bukan perataan (sama dengan Android)', () => {
    expect(escapeAlignPrefix('>>')).toBe('>>');
    expect(escapeAlignPrefix('>>\nteks')).toBe('>>\nteks');
  });
});
