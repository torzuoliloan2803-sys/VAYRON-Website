-- =====================================================================
-- VAYRON OPTIMIZER — migration 002 (à lancer dans Supabase > SQL Editor, APRÈS schema.sql)
-- Ajoute le statut « suspended » et renvoie le vrai statut dans redeem_license.
-- =====================================================================
alter table public.licenses drop constraint if exists licenses_status_check;
alter table public.licenses add constraint licenses_status_check check (status in ('active','revoked','suspended'));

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
  if l.status <> 'active' then return jsonb_build_object('ok', false, 'error', l.status); end if;

  if l.hwid is not null and l.hwid <> h then return jsonb_build_object('ok', false, 'error', 'hwid_mismatch'); end if;
  if l.type = 'one_time' and l.used then return jsonb_build_object('ok', false, 'error', 'already_used'); end if;
  if l.expires_at is not null and l.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'expired', 'expires_at', l.expires_at);
  end if;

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
grant execute on function public.redeem_license(text, text) to anon, authenticated, service_role;
