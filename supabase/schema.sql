-- Midad: database schema.
-- Run this once in the Supabase SQL editor of the new project.

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'محادثة جديدة',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  created_at timestamptz not null default now()
);

create index if not exists messages_conversation_idx
  on public.messages (conversation_id, created_at);

-- One row holds the whole policy: the system prompt, the owner's rules,
-- the model, the temperature and whether history is kept.
create table if not exists public.settings (
  id int primary key default 1,
  system_prompt text not null default '',
  rules text not null default '',
  model text not null default 'llama-3.3-70b-versatile',
  temperature numeric not null default 0.7,
  history_enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  constraint settings_single_row check (id = 1)
);

-- The browser never talks to Supabase directly: every query goes through the
-- Next.js server with the service-role key. RLS is on with no policies, so the
-- anon/public keys can read nothing even if one leaked.
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.settings enable row level security;
