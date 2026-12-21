-- core-cms v0.20.0: Öffentliche Dokumente unter der Adresse der Website (/dokumente/<kurzname>)
--
-- Einmal je Projekt im SQL-Editor von Supabase ausführen, vor oder nach dem Update auf v0.20.0 (beides geht:
-- Ohne die Datei zeigt der Admin unter „Dokumente“ einen Hinweis, sonst ändert sich nichts).
-- Kann gefahrlos mehrfach laufen. Ändert keine bestehenden Inhalte, entzieht niemandem Rechte.
-- Voraussetzung: 0.14.0_basis.sql (und 0.16.0_haertung.sql für updated_at).
--
-- 1. Tabelle site_documents: Kurzname (fester Link), Titel, Datei im Speicher, online/offline.
--    Besucher (anon) haben keinen Zugriff, auch nicht lesend. Die Website liest über den Server (Service-Role)
--    und liefert nur eingeschaltete Dokumente aus. So lässt sich auch keine Liste aller Kurznamen abrufen.
-- 2. Privater Speicherbereich „dokumente“: kein öffentlicher Supabase-Link, nur PDF, JPG, PNG, höchstens 50 MB.
--    Hochladen, Lesen und Löschen nur für angemeldete Admins.

-- 1 ───────────── Tabelle
create table if not exists public.site_documents (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique
    constraint site_documents_slug_check check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$'),
  title text not null
    constraint site_documents_title_check check (char_length(btrim(title)) between 1 and 200),
  storage_path text not null unique,
  mime_type text not null
    constraint site_documents_mime_check check (mime_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size bigint not null constraint site_documents_size_check check (size > 0),
  active boolean not null default true,
  as_download boolean not null default false,
  file_updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

revoke all on public.site_documents from anon;
grant select, insert, update, delete on public.site_documents to authenticated;
grant all on public.site_documents to service_role;
alter table public.site_documents enable row level security;

drop policy if exists "Admins manage site_documents" on public.site_documents;
create policy "Admins manage site_documents" on public.site_documents
  for all to authenticated using (true) with check (true);

do $$
begin
  if to_regprocedure('public.core_set_updated_at()') is not null then
    drop trigger if exists site_documents_updated_at on public.site_documents;
    create trigger site_documents_updated_at before update on public.site_documents
      for each row execute function public.core_set_updated_at();
  end if;
end $$;

-- 2 ───────────── Privater Speicherbereich
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dokumente', 'dokumente', false, 52428800, array['application/pdf', 'image/jpeg', 'image/png'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Admins read dokumente bucket" on storage.objects;
create policy "Admins read dokumente bucket" on storage.objects
  for select to authenticated using (bucket_id = 'dokumente');
drop policy if exists "Admins upload dokumente bucket" on storage.objects;
create policy "Admins upload dokumente bucket" on storage.objects
  for insert to authenticated with check (bucket_id = 'dokumente');
drop policy if exists "Admins delete dokumente bucket" on storage.objects;
create policy "Admins delete dokumente bucket" on storage.objects
  for delete to authenticated using (bucket_id = 'dokumente');
