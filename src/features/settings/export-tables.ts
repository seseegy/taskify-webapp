// Dipisah dari export-data.ts agar bisa diimpor tes (supabase/tests) tanpa menarik alias '@/' & DOM.
/** Tabel tersinkron yang ikut diekspor (isi file lampiran tetap di R2, hanya metadata). */
export const EXPORT_TABLES = [
  'user_settings',
  'tags',
  'taggings',
  'entity_links',
  'task_lists',
  'tasks',
  'journal_entries',
  'notes',
  'wallets',
  'categories',
  'debts',
  'recurring_transactions',
  'transactions',
  'budgets',
  'snippets',
  'snippet_files',
  'code_projects',
  'attachments',
  // Sandi: hanya ciphertext (aman diekspor; tidak bisa dibuka tanpa master password)
  'pw_keys',
  'pw_items',
  'pw_totp_log',
  // Konfigurasi: metadata teks biasa + isi versi terenkripsi (sama amannya dengan Sandi)
  'config_files',
  'config_versions',
  // Berkas publik: metadata (isi di R2). Memuat token tautan publik — perlakukan ekspor sebagai rahasia.
  'temp_files',
  // Kebiasaan: hanya angka per hari (nama aplikasi & jam buka tidak pernah meninggalkan HP).
  'habits',
  'habit_days',
] as const;
