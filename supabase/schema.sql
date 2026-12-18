-- =====================================================================
-- VAYRON — Licences + stockage images  (à coller dans Supabase > SQL Editor > Run)
-- =====================================================================
create extension if not exists pgcrypto;

create table if not exists public.licenses (
  id           uuid primary key default gen_random_uuid(),
  key          text unique not null,
  type         text not null check (type in ('one_time','week','month','lifetime')),
  status       text not null default 'active' check (status in ('active','revoked')),
  hwid         text,                       -- HWID du 1er PC qui active la clé
  discord_id   text,
  order_id     text unique,                -- 1 commande = 1 clé
  product_name text,
  note         text,
  used         boolean not null default false,   -- one_time : consommée
  created_at   timestamptz not null default now(),
  activated_at timestamptz,                -- 1re activation : la durée démarre ici
  expires_at   timestamptz,
  last_check   timestamptz
);
create index if not exists licenses_discord_idx on public.licenses (discord_id);

-- Sécurité : personne (anon / utilisateurs) ne peut lire ou modifier la table directement.
-- Seul le serveur VAYRON (clé service_role, qui ignore le RLS) y accède.
alter table public.licenses enable row level security;
revoke all on public.licenses from anon, authenticated;

-- ---------------------------------------------------------------------
-- Fonction appelée par l'APPLICATION (clé anon) : redeem_license(clé, hwid)
--   - 1re utilisation : lie la clé au HWID et démarre la durée
--   - ensuite : n'accepte que le même HWID
--   - one_time : utilisable une seule fois (consommée à la 1re activation)
-- ---------------------------------------------------------------------
create or replace function public.redeem_license(p_key text, p_hwid text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  l public.licenses;
  k text := upper(trim(coalesce(p_key, '')));
  h text := trim(coalesce(p_hwid, ''));
begin
  if length(k) < 10 or length(k) > 64 or length(h) < 8 or length(h) > 256 then
    return jsonb_build_object('ok', false, 'error', 'invalid_request');
  end if;

  select * into l from public.licenses where key = k for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'invalid_key'); end if;
  if l.status <> 'active' then return jsonb_build_object('ok', false, 'error', 'revoked'); end if;

  -- Déjà liée à un autre PC
  if l.hwid is not null and l.hwid <> h then
    return jsonb_build_object('ok', false, 'error', 'hwid_mismatch');
  end if;

  -- Usage unique déjà consommé
  if l.type = 'one_time' and l.used then
    return jsonb_build_object('ok', false, 'error', 'already_used');
  end if;

  -- Expirée
  if l.expires_at is not null and l.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'expired', 'expires_at', l.expires_at);
  end if;

  -- Activation (1re fois, ou re-liaison après un reset HWID par le staff)
  if l.hwid is null then
    update public.licenses set
      hwid = h,
      activated_at = coalesce(activated_at, now()),
      expires_at = case
        when expires_at is not null then expires_at
        when type = 'week'  then now() + interval '7 days'
        when type = 'month' then now() + interval '30 days'
        else null end,
      used = case when type = 'one_time' then true else used end,
      last_check = now()
    where id = l.id returning * into l;
    return jsonb_build_object('ok', true, 'type', l.type, 'expires_at', l.expires_at, 'first_activation', true);
  end if;

  update public.licenses set last_check = now() where id = l.id;
  return jsonb_build_object('ok', true, 'type', l.type, 'expires_at', l.expires_at, 'first_activation', false);
end;
$$;

revoke all on function public.redeem_license(text, text) from public;
grant execute on function public.redeem_license(text, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- Stockage public des images produits (upload depuis le panel staff)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do nothing;
