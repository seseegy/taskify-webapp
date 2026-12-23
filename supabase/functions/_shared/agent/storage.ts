// Kontrak penyimpanan berkas. Pelaksana: r2-storage.ts (produksi) & tiruan (tes).
export interface StoredObject {
  size: number;
  etag: string | null;
}

export interface Storage {
  /** URL PUT sementara. Ukuran ikut ditandatangani: berkas berukuran lain ditolak penyimpanan. */
  signPut(key: string, size: number, ttlSeconds: number): Promise<string>;
  /** URL GET sementara, selalu sebagai unduhan (tidak pernah ditampilkan sebagai halaman). */
  signGet(key: string, fileName: string, ttlSeconds: number): Promise<string>;
  /** null = objeknya belum/tidak ada. */
  head(key: string): Promise<StoredObject | null>;
}
