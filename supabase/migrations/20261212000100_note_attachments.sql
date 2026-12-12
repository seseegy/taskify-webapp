-- =============================================================================
-- Lampiran pada Catatan (notes)
-- =============================================================================
-- Migrasi `…_notes.sql` sengaja tidak memperluas `attachments.entity_type`, karena saat itu
-- Catatan belum punya lampiran. Kini editor Catatan di aplikasi Android menyimpan lampiran
-- (foto, rekaman suara, berkas) dengan entity_type 'note', dan pratinjau Catatan di webapp
-- merender tautan `attachment:<id>`. Tanpa migrasi ini, baris lampiran itu DITOLAK server
-- (kode 23514) saat upload, berakhir di `upload_errors`, lalu hilang dari perangkat setelah
-- sinkron. Objek R2-nya ikut terhapus sebagai yatim oleh pembersih harian.
--
-- Nama constraint = nama bawaan Postgres untuk CHECK inline di migrasi core_schema.
-- =============================================================================
alter table public.attachments drop constraint attachments_entity_type_check;
alter table public.attachments add constraint attachments_entity_type_check
  check (entity_type in ('task', 'journal_entry', 'transaction', 'snippet', 'code_project', 'note'));
