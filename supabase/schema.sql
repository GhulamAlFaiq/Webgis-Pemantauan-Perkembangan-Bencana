-- =========================================================
-- Skema keamanan WebGIS Pemantauan Bencana
-- Jalankan SEKALI SELURUHNYA di Supabase: SQL Editor > New query > Run.
-- PERHATIAN: setelah dijalankan, versi lama aplikasi (login app_users)
-- tidak bisa login maupun mengirim laporan lagi.
-- Aman dijalankan ulang.
-- =========================================================
begin;

-- ---------- 1. Profil pengguna ----------
create table if not exists public.profiles (
  id         uuid primary key references auth.users (id) on delete cascade,
  username   text not null,
  role       text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_username_lower_idx on public.profiles (lower(username));

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.username_available(candidate text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select not exists (select 1 from public.profiles where lower(username) = lower(candidate));
$$;

-- Profil dibuat otomatis saat daftar. Role SELALU 'user'.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  wanted text := coalesce(new.raw_user_meta_data ->> 'username', '');
begin
  if wanted !~ '^[A-Za-z0-9_.-]{3,30}$' then
    wanted := 'user_' || substr(replace(new.id::text, '-', ''), 1, 12);
  end if;
  if exists (select 1 from public.profiles where lower(username) = lower(wanted)) then
    wanted := left(wanted, 21) || '_' || substr(replace(new.id::text, '-', ''), 1, 8);
  end if;
  insert into public.profiles (id, username) values (new.id, wanted);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Profil untuk akun Auth yang sudah ada sebelum script ini
insert into public.profiles (id, username)
select id, 'user_' || substr(replace(id::text, '-', ''), 1, 12) from auth.users
on conflict (id) do nothing;

-- ---------- 2. Laporan warga ----------
alter table public.reports
  add column if not exists user_id uuid references auth.users (id) on delete set null;

-- Server yang menentukan pemilik, status awal, dan waktu (bukan browser)
create or replace function public.set_report_defaults()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if auth.uid() is not null then
      new.user_id := auth.uid();
      new.status := 'pending';
      new.created_at := now();
      new.expires_at := now() + interval '24 hours';
    end if;
  elsif new.status = 'approved' and old.status is distinct from 'approved' then
    -- masa tayang 24 jam dihitung sejak disetujui
    new.expires_at := now() + interval '24 hours';
  end if;
  return new;
end;
$$;

drop trigger if exists reports_set_defaults on public.reports;
create trigger reports_set_defaults
  before insert or update on public.reports
  for each row execute function public.set_report_defaults();

-- ---------- 3. Hak akses (RLS) ----------
-- Hapus semua policy lama pada tabel ini agar tidak ada celah yang tersisa
do $$
declare p record;
begin
  for p in select policyname, tablename from pg_policies
           where schemaname = 'public' and tablename in ('profiles', 'reports')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

alter table public.profiles enable row level security;
alter table public.reports  enable row level security;

revoke all on public.profiles, public.reports from anon, authenticated;

grant select on public.profiles to authenticated;
grant update (role) on public.profiles to authenticated;

grant select on public.reports to anon, authenticated;
grant insert (id, nama, jenis, deskripsi, lat, lng, photo_url) on public.reports to authenticated;
grant update (status) on public.reports to authenticated;

create policy "profil: lihat milik sendiri atau admin" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_admin());

-- Admin tidak bisa mengubah perannya sendiri, jadi selalu ada minimal satu admin
create policy "profil: admin ubah peran orang lain" on public.profiles
  for update to authenticated
  using (public.is_admin() and id <> auth.uid())
  with check (public.is_admin() and id <> auth.uid());

create policy "laporan: publik lihat yang disetujui" on public.reports
  for select to anon using (status = 'approved');

create policy "laporan: user lihat disetujui dan miliknya" on public.reports
  for select to authenticated
  using (status = 'approved' or user_id = auth.uid() or public.is_admin());

create policy "laporan: user kirim atas namanya" on public.reports
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and status = 'pending'
    and jenis in ('flood', 'landslide', 'wind', 'earthquake', 'other')
    and lat between -90 and 90
    and lng between -180 and 180
    and char_length(coalesce(nama, '')) <= 60
    and char_length(coalesce(deskripsi, '')) <= 1000
    -- foto hanya boleh dari folder milik pengirim di bucket aplikasi
    and (
      photo_url is null
      or starts_with(
           photo_url,
           'https://vxynzouszcgnvrjyzivy.supabase.co/storage/v1/object/public/disaster-photos/'
             || auth.uid()::text || '/')
    )
  );

create policy "laporan: admin moderasi" on public.reports
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

create policy "laporan: pemilik tandai selesai" on public.reports
  for update to authenticated
  using (user_id = auth.uid() and status in ('pending', 'approved'))
  with check (user_id = auth.uid() and status = 'resolved');

-- ---------- 4. Storage foto ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('disaster-photos', 'disaster-photos', true, 4194304,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

do $$
declare p record;
begin
  for p in select policyname from pg_policies
           where schemaname = 'storage' and tablename = 'objects'
             and (coalesce(qual, '') like '%disaster-photos%'
                  or coalesce(with_check, '') like '%disaster-photos%')
  loop
    execute format('drop policy %I on storage.objects', p.policyname);
  end loop;
end $$;

create policy "disaster-photos: user unggah ke foldernya" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'disaster-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- 5. Kunci tabel akun lama ----------
do $$
begin
  if to_regclass('public.app_users') is not null then
    alter table public.app_users enable row level security;
    revoke all on public.app_users from anon, authenticated;
  end if;
end $$;

commit;

-- =========================================================
-- SETELAH daftar lewat aplikasi, jadikan dirimu admin (ganti emailnya):
--
--   update public.profiles set role = 'admin'
--   where id = (select id from auth.users where email = 'emailkamu@contoh.com');
--
-- Setelah semuanya beres, tabel lama boleh dihapus:
--   drop table public.app_users;
-- =========================================================
