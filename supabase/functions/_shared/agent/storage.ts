// Kontrak penyimpanan berkas. Pelaksana: r2-storage.ts (produksi) & tiruan (tes).
export interface StoredObject {
  size: number;
  etag: string | null;
}

export interface Storage {
  /** URL PUT sementara. Ukuran ikut ditandatangani: berkas berukuran lain ditolak, begitu juga
   *  unggahan kedua ke kunci yang sama (If-None-Match: *). */
  signPut(key: string, size: number, ttlSeconds: number): Promise<string>;
  /** URL GET sementara, selalu sebagai unduhan (tidak pernah ditampilkan sebagai halaman). */
  signGet(key: string, fileName: string, ttlSeconds: number): Promise<string>;
  /** Persis `length` byte mulai `start`; galat bila objeknya hilang atau lebih pendek. */
  read(key: string, start: number, length: number): Promise<Uint8Array>;
  /** null = objeknya belum/tidak ada. */
  head(key: string): Promise<StoredObject | null>;
}
