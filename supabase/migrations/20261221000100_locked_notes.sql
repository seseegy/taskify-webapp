-- =============================================================================
-- Catatan & Jurnal TERKUNCI — isi dienkripsi DEK brankas Sandi (ujung ke ujung)
-- =============================================================================
-- Pengguna boleh mengunci satu catatan/entri jurnal. Isinya lalu dienkripsi DI PERANGKAT dengan
-- kunci data brankas Sandi (DEK), sama seperti versi Konfigurasi Vault (20261011000100):
--
--   enc  NULL   = tidak terkunci; isi di `content` (dan `mood` untuk jurnal) seperti biasa.
--   enc  terisi = terkunci: '<label kunci>.<base64(IV ‖ AES-256-GCM)>' dari JSON
--                 { content, mood } (lihat src/features/sandi/crypto.ts encryptLocked).
--                 `content` WAJIB '' dan `mood` WAJIB null — dijaga CHECK di bawah, sehingga
--                 klien versi lama yang belum mengenal kunci tidak bisa menulis isi teks biasa ke
--                 baris terkunci (ditolak 23514, masuk upload_errors; isi terenkripsi utuh).
--
-- Yang TETAP teks biasa (disengaja, metadata seperti di config_files): judul, tanggal, sematan,
-- tag (taggings), tautan, lampiran. Server/backup/ekspor hanya melihat ciphertext isinya.
--
-- Rotasi kunci brankas WAJIB ikut mengenkripsi ulang baris terkunci, kalau tidak ganti master
-- password membuat isinya tidak bisa dibuka selamanya:
--   * trigger vault_enc_guard (label kunci harus kunci saat ini) dipasang di kedua tabel, hanya
--     untuk tulisan yang MENGISI enc (membuka kunci = enc → null tidak memakai DEK);
--   * apply_vault_rotation diganti: kelengkapan, versi, dan penulisan ulang mencakup baris
--     dengan enc terisi di kedua tabel. Selebihnya SAMA PERSIS dengan 20261101000100.
-- Daftar klien: VAULT_ENCRYPTED_TABLES (src/db/schema.ts) & rekeyVaultRows; APK: SandiService.
-- =============================================================================

alter table public.notes add column if not exists enc text;
alter table public.notes drop constraint if exists notes_locked_has_no_plaintext;
alter table public.notes add constraint notes_locked_has_no_plaintext
  check (enc is null or content = '');

alter table public.journal_entries add column if not exists enc text;
alter table public.journal_entries drop constraint if exists journal_entries_locked_has_no_plaintext;
alter table public.journal_entries add constraint journal_entries_locked_has_no_plaintext
  check (enc is null or (content = '' and mood is null));

comment on column public.notes.enc is
  'Isi terkunci (ciphertext DEK Sandi). Terisi ⇒ content kosong. Lihat 20261221000100_locked_notes.sql.';
comment on column public.journal_entries.enc is
  'Isi + mood terkunci (ciphertext DEK Sandi). Terisi ⇒ content kosong & mood null.';

drop trigger if exists vault_enc_guard on public.notes;
create trigger vault_enc_guard before insert or update of enc on public.notes
  for each row when (new.enc is not null) execute function public.vault_enc_guard();
drop trigger if exists vault_enc_guard on public.journal_entries;
create trigger vault_enc_guard before insert or update of enc on public.journal_entries
  for each row when (new.enc is not null) execute function public.vault_enc_guard();

-- -----------------------------------------------------------------------------
-- Rotasi atomik — salinan 20261101000100 + catatan & jurnal terkunci
-- -----------------------------------------------------------------------------
create or replace function public.apply_vault_rotation(p_key jsonb, p_rows jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  key_id uuid;
  current_wrapped text;
  missing text;
  n integer := 0;
  c integer;
begin
  if uid is null then
    raise exception 'Butuh sesi login' using errcode = '42501';
  end if;
  if jsonb_typeof(p_key) is distinct from 'object'
     or jsonb_typeof(p_rows) is distinct from 'array'
     or nullif(p_key->>'id', '') is null
     or nullif(p_key->>'wrapped_key', '') is null then
    raise exception 'Bentuk rotasi kunci tidak valid' using errcode = '23V05';
  end if;

  key_id := (p_key->>'id')::uuid;
  -- FOR UPDATE: rotasi lain & tulisan terenkripsi (vault_enc_guard, FOR SHARE) menunggu
  select k.wrapped_key into current_wrapped
    from public.pw_keys k where k.id = key_id and k.user_id = uid
    for update;
  if not found then
    raise exception 'Brankas tidak ditemukan' using errcode = '23V05';
  end if;

  -- Rotasi format lama (tanpa label asal) — antrean klien versi lama yang baru diunggah setelah
  -- aplikasi diperbarui: jangan diterapkan, tetapi CATAT bahwa tulisan tanpa label tidak bisa
  -- dipercaya lagi (tulisan berikutnya di antrean itu memakai DEK yang tidak diterima). Diperiksa
  -- SEBELUM validasi baris (antrean lama tidak punya `b`), dan harus COMMIT → dikembalikan
  -- sebagai hasil, bukan raise.
  if nullif(p_key->>'rotated_from', '') is null then
    perform set_config('taskify.vault_rotation', 'on', true);
    update public.pw_keys k set labels_required_at = coalesce(k.labels_required_at, now())
     where k.id = key_id;
    perform set_config('taskify.vault_rotation', '', true);
    return jsonb_build_object(
      'code', '23V05',
      'message', 'Ganti kunci brankas dari aplikasi versi lama ditolak. Perbarui aplikasi lalu ulangi.');
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_rows) e
     where jsonb_typeof(e) <> 'object'
        or coalesce(e->>'t', '') not in ('pw_items', 'pw_totp_log', 'config_versions',
                                         'notes', 'journal_entries')
        or nullif(e->>'id', '') is null
        -- b = sidik (vault_key_ref) `enc` yang DIDEKRIPSI klien: versi baris yang dirotasi
        or coalesce(e->>'b', '') !~ '^[0-9a-f]{16}$'
  ) then
    raise exception 'Baris rotasi kunci tidak valid' using errcode = '23V05';
  end if;

  -- Respons rotasi ini hilang di jaringan lalu diulang: sudah diterima, jangan laporkan ditolak
  if current_wrapped = p_key->>'wrapped_key' then
    return jsonb_build_object('reencrypted', 0, 'replayed', true);
  end if;

  if p_key->>'rotated_from' <> public.vault_key_ref(current_wrapped) then
    raise exception 'Kunci brankas di server sudah berubah sejak perangkat ini membukanya'
      using errcode = '23V01';
  end if;

  -- Kelengkapan: setiap baris terenkripsi milik user di server harus ada di p_rows
  with provided as (
    select e->>'t' as t, (e->>'id')::uuid as id from jsonb_array_elements(p_rows) e
  )
  select string_agg(m.t, ', ') into missing from (
    select 'pw_items' as t from public.pw_items i
     where i.user_id = uid
       and not exists (select 1 from provided p where p.t = 'pw_items' and p.id = i.id)
    union all
    select 'pw_totp_log' from public.pw_totp_log l
     where l.user_id = uid
       and not exists (select 1 from provided p where p.t = 'pw_totp_log' and p.id = l.id)
    union all
    select 'config_versions' from public.config_versions v
     where v.user_id = uid
       and not exists (select 1 from provided p where p.t = 'config_versions' and p.id = v.id)
    union all
    -- Catatan & jurnal TERKUNCI (enc terisi). Yang tidak terkunci tidak memakai DEK.
    select 'notes' from public.notes nt
     where nt.user_id = uid and nt.enc is not null
       and not exists (select 1 from provided p where p.t = 'notes' and p.id = nt.id)
    union all
    select 'journal_entries' from public.journal_entries je
     where je.user_id = uid and je.enc is not null
       and not exists (select 1 from provided p where p.t = 'journal_entries' and p.id = je.id)
    limit 1
  ) m;
  if missing is not null then
    raise exception 'Sinkronisasi belum lengkap: ada data brankas di server (%) yang belum ada di perangkat ini', missing
      using errcode = '23V02';
  end if;

  -- Versi: baris di server harus PERSIS yang dibuka & dienkripsi ulang klien. Edit dari perangkat
  -- lain yang tiba di sela pemeriksaan klien dan RPC ini tidak boleh tertimpa salinan yang basi
  -- (atau, untuk baris yang tidak bisa dibuka klien, dibiarkan dengan kunci yang akan dibuang).
  with provided as (
    select e->>'t' as t, (e->>'id')::uuid as id, e->>'b' as b from jsonb_array_elements(p_rows) e
  )
  select string_agg(m.t, ', ') into missing from (
    select 'pw_items' as t from public.pw_items i join provided p on p.t = 'pw_items' and p.id = i.id
     where i.user_id = uid and public.vault_key_ref(i.enc) <> p.b
    union all
    select 'pw_totp_log' from public.pw_totp_log l join provided p on p.t = 'pw_totp_log' and p.id = l.id
     where l.user_id = uid and public.vault_key_ref(l.enc) <> p.b
    union all
    select 'config_versions' from public.config_versions v
      join provided p on p.t = 'config_versions' and p.id = v.id
     where v.user_id = uid and public.vault_key_ref(v.enc) <> p.b
    union all
    -- IS DISTINCT FROM: catatan yang kuncinya dilepas perangkat lain (enc kini null) juga
    -- dianggap berubah — jangan pasang ciphertext ke baris yang isinya sudah teks biasa.
    select 'notes' from public.notes nt
      join provided p on p.t = 'notes' and p.id = nt.id
     where nt.user_id = uid and public.vault_key_ref(nt.enc) is distinct from p.b
    union all
    select 'journal_entries' from public.journal_entries je
      join provided p on p.t = 'journal_entries' and p.id = je.id
     where je.user_id = uid and public.vault_key_ref(je.enc) is distinct from p.b
    limit 1
  ) m;
  if missing is not null then
    raise exception 'Data brankas (%) baru saja diubah di perangkat lain; ulangi setelah sinkron', missing
      using errcode = '23V02';
  end if;

  perform set_config('taskify.vault_rotation', 'on', true);

  update public.pw_keys k set
    version              = coalesce((p_key->>'version')::smallint, k.version),
    kdf                  = coalesce(p_key->>'kdf', k.kdf),
    iterations           = coalesce((p_key->>'iterations')::integer, k.iterations),
    salt                 = coalesce(p_key->>'salt', k.salt),
    wrapped_key          = p_key->>'wrapped_key',
    recovery_salt        = coalesce(p_key->>'recovery_salt', k.recovery_salt),
    recovery_wrapped_key = coalesce(p_key->>'recovery_wrapped_key', k.recovery_wrapped_key),
    rotated_from         = p_key->>'rotated_from',
    labels_required_at   = coalesce(k.labels_required_at, now())
  where k.id = key_id;

  -- Isi baru. Trigger vault_enc_guard memeriksa label tiap baris terhadap kunci yang BARU saja
  -- dipasang di atas (transaksi yang sama). Baris yang sudah tidak ada di server dilewati.
  with x as (
    select (e->>'id')::uuid as id, e->>'enc' as enc, (e->>'v')::smallint as v
      from jsonb_array_elements(p_rows) e where e->>'t' = 'pw_items' and e->>'enc' is not null
  )
  update public.pw_items pi set enc = x.enc, v = coalesce(x.v, pi.v)
    from x where pi.id = x.id and pi.user_id = uid;
  get diagnostics c = row_count; n := n + c;

  with x as (
    select (e->>'id')::uuid as id, e->>'enc' as enc, (e->>'v')::smallint as v
      from jsonb_array_elements(p_rows) e where e->>'t' = 'pw_totp_log' and e->>'enc' is not null
  )
  update public.pw_totp_log tl set enc = x.enc, v = coalesce(x.v, tl.v)
    from x where tl.id = x.id and tl.user_id = uid;
  get diagnostics c = row_count; n := n + c;

  with x as (
    select (e->>'id')::uuid as id, e->>'enc' as enc, (e->>'v')::smallint as v
      from jsonb_array_elements(p_rows) e where e->>'t' = 'config_versions' and e->>'enc' is not null
  )
  update public.config_versions cv set enc = x.enc, v = coalesce(x.v, cv.v)
    from x where cv.id = x.id and cv.user_id = uid;
  get diagnostics c = row_count; n := n + c;

  -- Catatan & jurnal terkunci: hanya ciphertext-nya yang diganti (tidak punya kolom `v`).
  with x as (
    select (e->>'id')::uuid as id, e->>'enc' as enc
      from jsonb_array_elements(p_rows) e where e->>'t' = 'notes' and e->>'enc' is not null
  )
  update public.notes nt set enc = x.enc
    from x where nt.id = x.id and nt.user_id = uid and nt.enc is not null;
  get diagnostics c = row_count; n := n + c;

  with x as (
    select (e->>'id')::uuid as id, e->>'enc' as enc
      from jsonb_array_elements(p_rows) e where e->>'t' = 'journal_entries' and e->>'enc' is not null
  )
  update public.journal_entries je set enc = x.enc
    from x where je.id = x.id and je.user_id = uid and je.enc is not null;
  get diagnostics c = row_count; n := n + c;

  perform set_config('taskify.vault_rotation', '', true);
  return jsonb_build_object('reencrypted', n);
end;
$$;
revoke all on function public.apply_vault_rotation(jsonb, jsonb) from public, anon;
grant execute on function public.apply_vault_rotation(jsonb, jsonb) to authenticated;
