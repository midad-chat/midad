-- Files and retrieval for Midad (stage 2).
create extension if not exists vector;

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  filename text not null,
  mime_type text,
  byte_size int,
  page_count int,
  content_hash text,
  processing_status text not null default 'ready',
  created_at timestamptz not null default now()
);

create table if not exists public.document_chunks (
  id bigint generated always as identity primary key,
  document_id uuid not null references public.documents(id) on delete cascade,
  chunk_index int not null,
  content text not null,
  metadata jsonb not null default '{}'::jsonb,
  embedding vector(768),
  tsv tsvector generated always as (to_tsvector('simple', content)) stored,
  created_at timestamptz not null default now()
);

create index if not exists document_chunks_doc_idx on public.document_chunks (document_id, chunk_index);
create index if not exists document_chunks_tsv_idx on public.document_chunks using gin (tsv);

alter table public.documents enable row level security;
alter table public.document_chunks enable row level security;

grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
