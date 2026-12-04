-- =====================================================================
-- WebGIS Pemantauan Bencana — Migrasi Keamanan (Tahap 1)
-- Idempotent: aman dijalankan berulang di Supabase SQL Editor.
-- Sesuaikan dengan SKEMA SAAT INI:
--   - app_users (legacy)  : id text PK, username, password, role, created_at
--   - reports             : id text PK, created_at, expires_at NOT NULL,
--                           nama, jenis, deskripsi, lat, lng, status, photo_url
--   - bucket storage      : disaster-photos (public, 4 MB)
-- Setelah dijalankan, login lama (username/password) tidak berlaku.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Tabel profiles: sumber kebenaran peran, terhubung ke auth.users
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Pengguna',
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Trigger pada auth.users: SELALU buat profil dengan role 'user'
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, role, created_at)
  values (
    new.id,
    left(coalesce(
      new.raw_user_meta_data ->> 'name',
      new.raw_user_meta_data ->> 'full_name',
      'Pengguna'
    ), 40),
    'user',
    now()
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Isi profil untuk user auth yang SUDAH ada
insert into public.profiles (id, display_name, role, created_at)
select
  u.id,
  left(coalesce(
    u.raw_user_meta_data ->> 'name',
    u.raw_user_meta_data ->> 'full_name',
    'Pengguna'
  ), 40),
  'user',
  u.created_at
from auth.users u
on conflict (id) do nothing;

-- ---------------------------------------------------------------------
-- 3. Fungsi pembantu is_admin()
-- ---------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- ---------------------------------------------------------------------
-- 4. Kolom baru pada reports
-- ---------------------------------------------------------------------
alter table public.reports add column if not exists user_id uuid;
alter table public.reports add column if not exists is_anonymous boolean not null default false;
alter table public.reports add column if not exists moderated_by uuid;
alter table public.reports add column if not exists moderated_at timestamptz;

-- expires_at sekarang bernilai NULL untuk laporan pending;
-- mulai diisi saat laporan disetujui (lihat trigger BEFORE UPDATE).
alter table public.reports alter column expires_at drop not null;

-- ---------------------------------------------------------------------
-- 5. Trigger reports: paksa nilai server, batasi 5 laporan/jam, isi nama
-- ---------------------------------------------------------------------
create or replace function public.reports_before_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_count int;
begin
  if auth.uid() is null then
    raise exception 'Login diperlukan untuk melapor.';
  end if;

  new.user_id := auth.uid();
  new.status := 'pending';
  new.created_at := coalesce(new.created_at, now());
  new.expires_at := null;
  new.moderated_by := null;
  new.moderated_at := null;

  select count(*) into v_count
  from public.reports
  where user_id = auth.uid()
    and created_at > now() - interval '1 hour';

  if coalesce(v_count, 0) >= 5 then
    raise exception 'Batas 5 laporan per jam tercapai. Coba lagi nanti.';
  end if;

  if coalesce(new.is_anonymous, false) then
    new.nama := 'Anonim';
  else
    select display_name into v_name
    from public.profiles
    where id = auth.uid();
    new.nama := coalesce(nullif(v_name, ''), 'Pengguna');
  end if;

  return new;
end;
$$;

drop trigger if exists reports_before_insert_trigger on public.reports;
create trigger reports_before_insert_trigger
  before insert on public.reports
  for each row execute function public.reports_before_insert();

create or replace function public.reports_before_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    new.expires_at := now() + interval '24 hours';
    new.moderated_by := coalesce(auth.uid(), old.moderated_by);
    new.moderated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists reports_before_update_trigger on public.reports;
create trigger reports_before_update_trigger
  before update on public.reports
  for each row execute function public.reports_before_update();

-- ---------------------------------------------------------------------
-- 6. Constraint integritas (NOT VALID agar data lama tidak gagal)
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'reports_nama_length' and conrelid = 'public.reports'::regclass) then
    alter table public.reports add constraint reports_nama_length check (char_length(nama) between 1 and 80) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_jenis_valid' and conrelid = 'public.reports'::regclass) then
    alter table public.reports add constraint reports_jenis_valid check (jenis in ('flood','landslide','wind','earthquake','other')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_deskripsi_length' and conrelid = 'public.reports'::regclass) then
    alter table public.reports add constraint reports_deskripsi_length check (deskripsi is null or char_length(deskripsi) <= 1000) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_lat_range' and conrelid = 'public.reports'::regclass) then
    alter table public.reports add constraint reports_lat_range check (lat between -90 and 90) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_lng_range' and conrelid = 'public.reports'::regclass) then
    alter table public.reports add constraint reports_lng_range check (lng between -180 and 180) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reports_photo_url_prefix' and conrelid = 'public.reports'::regclass) then
    alter table public.reports add constraint reports_photo_url_prefix
      check (photo_url is null or photo_url like 'https://vxynzouszcgnvrjyzivy.supabase.co/storage/v1/object/%') not valid;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 7. Index
-- ---------------------------------------------------------------------
create index if not exists reports_status_expires_idx on public.reports (status, expires_at);
create index if not exists reports_user_created_idx on public.reports (user_id, created_at);

-- ---------------------------------------------------------------------
-- 8. Hapus policy lama, aktifkan RLS
-- ---------------------------------------------------------------------
do $$
declare p record;
begin
  for p in
    select policyname, tablename, schemaname
    from pg_policies
    where schemaname = 'public' and tablename in ('reports', 'app_users', 'profiles')
  loop
    execute format('drop policy if exists %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
end $$;

-- Policy storage.objects untuk bucket disaster-photos (lama)
drop policy if exists "anon update disaster-photos" on storage.objects;
drop policy if exists "Allow Public Upload" on storage.objects;
drop policy if exists "Public Insert Access" on storage.objects;
-- Policy storage.objects untuk bucket disaster-photos (milik migrasi ini)
drop policy if exists "storage_disaster_photos_select" on storage.objects;
drop policy if exists "storage_disaster_photos_insert" on storage.objects;

alter table public.reports enable row level security;
alter table public.profiles enable row level security;
alter table public.app_users enable row level security;

-- ---------------------------------------------------------------------
-- 9. Policy baru
-- ---------------------------------------------------------------------
-- reports: baca
create policy "reports_select_public" on public.reports for select
  using (status = 'approved' and expires_at is not null and expires_at > now());
create policy "reports_select_owner" on public.reports for select
  using (auth.uid() = user_id);
create policy "reports_select_admin" on public.reports for select
  using (is_admin());

-- reports: insert (authenticated, milik sendiri, status pending)
create policy "reports_insert_authenticated" on public.reports for insert
  with check (auth.role() = 'authenticated' and user_id = auth.uid() and status = 'pending');

-- reports: update & delete hanya admin
create policy "reports_update_admin" on public.reports for update
  using (is_admin()) with check (is_admin());
create policy "reports_delete_admin" on public.reports for delete
  using (is_admin());

-- profiles: baca milik sendiri atau admin
create policy "profiles_select_own_or_admin" on public.profiles for select
  using (id = auth.uid() or is_admin());

-- storage disaster-photos: baca publik, upload hanya folder <uid>/
create policy "storage_disaster_photos_select" on storage.objects for select
  using (bucket_id = 'disaster-photos');
create policy "storage_disaster_photos_insert" on storage.objects for insert
  with check (
    bucket_id = 'disaster-photos'
    and auth.role() = 'authenticated'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- ---------------------------------------------------------------------
-- 10. Cabut hak akses bawaan Supabase yang terlalu longgar
-- ---------------------------------------------------------------------
revoke insert, update, delete on public.reports from anon;
revoke all on public.profiles from anon;
revoke insert, update, delete on public.profiles from authenticated;
revoke all on public.app_users from anon;
revoke all on public.app_users from authenticated;

-- ---------------------------------------------------------------------
-- 11. RPC (hak diperiksa di dalam fungsi)
-- ---------------------------------------------------------------------
create or replace function public.resolve_report(report_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid;
  v_status text;
begin
  select user_id, status into v_user, v_status
  from public.reports
  where id = report_id;

  if not found then
    raise exception 'Laporan tidak ditemukan.';
  end if;

  if v_status = 'resolved' then
    return;
  end if;

  if is_admin() then
    update public.reports
       set status = 'resolved',
           moderated_by = auth.uid(),
           moderated_at = now()
     where id = report_id;
  elsif v_user = auth.uid() then
    update public.reports
       set status = 'resolved'
     where id = report_id;
  else
    raise exception 'Anda tidak memiliki izin untuk menyelesaikan laporan ini.';
  end if;
end;
$$;

create or replace function public.set_user_role(target_user uuid, new_role text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Anda bukan admin.';
  end if;
  if target_user = auth.uid() then
    raise exception 'Tidak dapat mengubah peran diri sendiri.';
  end if;
  if new_role not in ('user', 'admin') then
    raise exception 'Peran tidak valid.';
  end if;

  update public.profiles
     set role = new_role
   where id = target_user;

  if not found then
    raise exception 'Pengguna tidak ditemukan.';
  end if;
end;
$$;

create or replace function public.admin_list_users()
returns table (id uuid, display_name text, role text, email text)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Anda bukan admin.';
  end if;

  return query
    select p.id, p.display_name, p.role, u.email
    from public.profiles p
    join auth.users u on u.id = p.id
    order by p.created_at desc;
end;
$$;

revoke all on function public.resolve_report(text) from public;
revoke all on function public.resolve_report(text) from anon;
grant execute on function public.resolve_report(text) to authenticated;

revoke all on function public.set_user_role(uuid, text) from public;
revoke all on function public.set_user_role(uuid, text) from anon;
grant execute on function public.set_user_role(uuid, text) to authenticated;

revoke all on function public.admin_list_users() from public;
revoke all on function public.admin_list_users() from anon;
grant execute on function public.admin_list_users() to authenticated;

-- ---------------------------------------------------------------------
-- 12. Bucket disaster-photos: batas tipe MIME & ukuran
-- ---------------------------------------------------------------------
update storage.buckets
   set public = true,
       file_size_limit = 4194304,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'disaster-photos';

-- ---------------------------------------------------------------------
-- 13. Cara menjadikan akun pertama admin
--     Ganti alamat email di bawah, jalankan sekali, lalu login dengan
--     akun Google tersebut.
-- ---------------------------------------------------------------------
-- update public.profiles
--    set role = 'admin'
--  where id = (select id from auth.users where email = 'admin@example.com');