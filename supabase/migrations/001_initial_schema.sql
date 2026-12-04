-- RIKZEN DOCUMENT — PostgreSQL / Supabase Reference Migration
-- Tables: profiles, folders, documents + Private Bucket Storage Policies

create extension if not exists "pgcrypto";

-- 1. Profiles table
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null unique,
  avatar_url text default '',
  created_at timestamptz not null default now()
);

-- 2. Folders table
create table if not exists public.folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  icon text not null default 'folder',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_folders_user_id on public.folders(user_id);

-- 3. Documents table
create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  folder_id uuid not null references public.folders(id) on delete restrict,
  name text not null check (char_length(name) between 1 and 200),
  original_filename text not null,
  storage_path text not null unique,
  file_type text not null,
  file_size bigint not null check (file_size > 0 and file_size <= 26214400),
  description text not null default '',
  is_favorite boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_documents_user_id on public.documents(user_id);
create index if not exists idx_documents_folder_id on public.documents(folder_id);
create index if not exists idx_documents_deleted_at on public.documents(user_id, deleted_at);
create index if not exists idx_documents_favorite on public.documents(user_id, is_favorite) where deleted_at is null;

-- 4. Enable Row Level Security (RLS) on every user-owned table
alter table public.profiles enable row level security;
alter table public.folders enable row level security;
alter table public.documents enable row level security;

-- Profiles RLS
create policy "profiles_select_own" on public.profiles for select using (auth.uid() = id);
create policy "profiles_insert_own" on public.profiles for insert with check (auth.uid() = id);
create policy "profiles_update_own" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);
create policy "profiles_delete_own" on public.profiles for delete using (auth.uid() = id);

-- Folders RLS
create policy "folders_select_own" on public.folders for select using (auth.uid() = user_id);
create policy "folders_insert_own" on public.folders for insert with check (auth.uid() = user_id);
create policy "folders_update_own" on public.folders for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "folders_delete_own" on public.folders for delete using (auth.uid() = user_id);

-- Documents RLS
create policy "documents_select_own" on public.documents for select using (auth.uid() = user_id);
create policy "documents_insert_own" on public.documents for insert with check (auth.uid() = user_id);
create policy "documents_update_own" on public.documents for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "documents_delete_own" on public.documents for delete using (auth.uid() = user_id);

-- 5. Private Storage Bucket: rikzen-documents
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'rikzen-documents',
  'rikzen-documents',
  false,
  26214400,
  array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]
)
on conflict (id) do nothing;

-- Private Storage Object Policies (first path segment must equal auth.uid())
create policy "rikzen_storage_select_own" on storage.objects
  for select using (bucket_id = 'rikzen-documents' and auth.uid()::text = (storage.foldername(name))[1]);
create policy "rikzen_storage_insert_own" on storage.objects
  for insert with check (bucket_id = 'rikzen-documents' and auth.uid()::text = (storage.foldername(name))[1]);
create policy "rikzen_storage_update_own" on storage.objects
  for update using (bucket_id = 'rikzen-documents' and auth.uid()::text = (storage.foldername(name))[1]);
create policy "rikzen_storage_delete_own" on storage.objects
  for delete using (bucket_id = 'rikzen-documents' and auth.uid()::text = (storage.foldername(name))[1]);
