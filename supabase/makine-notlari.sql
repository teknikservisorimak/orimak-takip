-- ═══════════════════════════════════════════════════════════════
--  ORİMAK Takip — Makine Notları (Servis Takip › Makine) veritabanı kurulumu
--  Supabase → SQL Editor'a yapıştırıp bir kez "Run" deyin.
--  Tekrar çalıştırmak zararsızdır; mevcut hiçbir tabloya dokunmaz.
--  Önce kurulum.sql (Asistan) çalıştırılmış olmalıdır.
-- ═══════════════════════════════════════════════════════════════

create table if not exists public.mk_notlar (
  id         bigint generated always as identity primary key,
  baslik     text not null,
  metin      text not null default '',
  yazan      text not null,
  olusturma  timestamptz not null default now(),
  guncelleme timestamptz not null default now()
);

create table if not exists public.mk_dosyalar (
  id         bigint generated always as identity primary key,
  not_id     bigint not null references public.mk_notlar(id) on delete cascade,
  ad         text not null,
  yol        text not null unique,
  boyut      bigint not null,
  hazir      boolean not null default false,   -- yükleme tamamlanınca true
  yukleyen   text not null,
  olusturma  timestamptz not null default now()
);
create index if not exists mk_dosyalar_not_idx on public.mk_dosyalar (not_id);

-- Politika YOK → sitedeki açık anahtarla okunamaz/yazılamaz; yalnızca "makine-notlari" fonksiyonu erişir.
alter table public.mk_notlar   enable row level security;
alter table public.mk_dosyalar enable row level security;

-- PDF deposu: kapalı (private), dosya başına en fazla 50 MB (ücretsiz plan sınırı)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('makine-pdf', 'makine-pdf', false, 52428800, array['application/pdf'])
on conflict (id) do nothing;
