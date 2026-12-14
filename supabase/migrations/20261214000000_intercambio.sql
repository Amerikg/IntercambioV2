begin;

create schema hermana_private;
revoke all on schema hermana_private from public, anon, authenticated;

create table public.hermana_admin_users (
  user_id uuid primary key references auth.users(id) on delete restrict
);

create table public.hermana_participants (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  name text not null check (pg_catalog.length(pg_catalog.btrim(name)) between 1 and 80),
  attendance_confirmed_at timestamptz,
  excluded_at timestamptz,
  active boolean not null default true,
  check (attendance_confirmed_at is null or excluded_at is null)
);

create table hermana_private.identities (
  participant_id uuid primary key references public.hermana_participants(id) on delete restrict,
  email text not null unique check (email = pg_catalog.lower(pg_catalog.btrim(email)) and email <> ''),
  user_id uuid unique references auth.users(id) on delete restrict
);

create table public.hermana_wishlists (
  participant_id uuid primary key references public.hermana_participants(id) on delete restrict,
  tastes text not null default '' check (pg_catalog.length(tastes) <= 1000),
  wishlist text not null default '' check (pg_catalog.length(wishlist) <= 1500),
  updated_at timestamptz not null default pg_catalog.now()
);

create table public.hermana_app_settings (
  id boolean primary key default true check (id),
  draw_authorized boolean not null default false,
  draw_created boolean not null default false,
  check (not draw_created or draw_authorized)
);
insert into public.hermana_app_settings (id) values (true);

create table public.hermana_assignments (
  giver_id uuid primary key references public.hermana_participants(id) on delete restrict,
  recipient_id uuid not null unique references public.hermana_participants(id) on delete restrict,
  check (giver_id <> recipient_id)
);

alter table public.hermana_admin_users enable row level security;
alter table public.hermana_participants enable row level security;
alter table hermana_private.identities enable row level security;
alter table public.hermana_wishlists enable row level security;
alter table public.hermana_app_settings enable row level security;
alter table public.hermana_assignments enable row level security;

revoke all on public.hermana_admin_users, public.hermana_participants, public.hermana_wishlists,
  public.hermana_app_settings, public.hermana_assignments from public, anon, authenticated;
revoke all on hermana_private.identities from public, anon, authenticated;

create function hermana_private.is_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.hermana_admin_users where user_id = auth.uid())
$$;

create function hermana_private.current_participant_id()
returns uuid language sql stable security definer set search_path = ''
as $$
  select i.participant_id
  from hermana_private.identities i
  join public.hermana_participants p on p.id = i.participant_id
  join auth.users u on u.id = i.user_id
  where i.user_id = auth.uid() and p.active and u.email_confirmed_at is not null
    and pg_catalog.lower(pg_catalog.btrim(u.email)) = i.email
$$;

create function hermana_private.touch_wishlist()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end
$$;
create trigger wishlists_touch before update on public.hermana_wishlists
  for each row execute function hermana_private.touch_wishlist();
revoke all on function hermana_private.touch_wishlist() from public, anon, authenticated;

revoke all on function hermana_private.is_admin() from public, anon, authenticated;
revoke all on function hermana_private.current_participant_id() from public, anon, authenticated;
grant usage on schema hermana_private to authenticated;
grant execute on function hermana_private.is_admin() to authenticated;
grant execute on function hermana_private.current_participant_id() to authenticated;

create policy admin_users_self on public.hermana_admin_users for select to authenticated
  using (user_id = auth.uid());
create policy participants_member_read on public.hermana_participants for select to authenticated
  using (hermana_private.is_admin() or hermana_private.current_participant_id() is not null);
create policy wishlists_member_read on public.hermana_wishlists for select to authenticated
  using (hermana_private.is_admin() or hermana_private.current_participant_id() is not null);
create policy wishlists_owner_insert on public.hermana_wishlists for insert to authenticated
  with check (participant_id = hermana_private.current_participant_id());
create policy wishlists_owner_update on public.hermana_wishlists for update to authenticated
  using (participant_id = hermana_private.current_participant_id())
  with check (participant_id = hermana_private.current_participant_id());
create policy app_settings_member_read on public.hermana_app_settings for select to authenticated
  using (hermana_private.is_admin() or hermana_private.current_participant_id() is not null);
create policy assignments_owner_read on public.hermana_assignments for select to authenticated
  using (giver_id = hermana_private.current_participant_id());

grant select on public.hermana_admin_users, public.hermana_participants, public.hermana_wishlists,
  public.hermana_app_settings, public.hermana_assignments to authenticated;
grant insert, update on public.hermana_wishlists to authenticated;

create function public.hermana_claim_current_participant()
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_id uuid;
begin
  if v_uid is null then raise exception 'authentication required'; end if;
  select pg_catalog.lower(pg_catalog.btrim(u.email)) into v_email
    from auth.users u where u.id = v_uid and u.email_confirmed_at is not null;
  if v_email is null or v_email = '' then return null; end if;

  perform 1 from public.hermana_app_settings where id for update;
  select i.participant_id into v_id
    from hermana_private.identities i
    join public.hermana_participants p on p.id = i.participant_id
    where i.user_id = v_uid and i.email = v_email and p.active;
  if found then return v_id; end if;

  update hermana_private.identities i set user_id = v_uid
    from public.hermana_participants p
    where i.participant_id = p.id and p.active and i.email = v_email
      and i.user_id is null
      and not exists (select 1 from hermana_private.identities bound where bound.user_id = v_uid)
    returning i.participant_id into v_id;
  return v_id;
end
$$;

create function public.hermana_admin_roster()
returns table (id uuid, name text, email text, attendance_confirmed_at timestamptz,
               excluded_at timestamptz, active boolean, user_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  return query select p.id, p.name, i.email, p.attendance_confirmed_at, p.excluded_at, p.active, i.user_id
    from public.hermana_participants p join hermana_private.identities i on i.participant_id = p.id
    order by p.name, p.id;
end
$$;

create function public.hermana_admin_add_participant(p_name text, p_email text)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare v_id uuid; v_authorized boolean; v_email text;
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  select draw_authorized into v_authorized from public.hermana_app_settings where id for update;
  if v_authorized then raise exception 'roster is locked'; end if;
  v_email := pg_catalog.lower(pg_catalog.btrim(p_email));
  if p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) not between 1 and 80
     or v_email is null or pg_catalog.length(v_email) > 254
     or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+$' then
    raise exception 'name and email required';
  end if;
  insert into public.hermana_participants (name) values (pg_catalog.btrim(p_name)) returning id into v_id;
  insert into hermana_private.identities (participant_id, email) values (v_id, v_email);
  return v_id;
end
$$;

create function public.hermana_admin_remove_participant(p_participant_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_authorized boolean;
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  select draw_authorized into v_authorized from public.hermana_app_settings where id for update;
  if v_authorized then raise exception 'roster is locked'; end if;
  if not exists (select 1 from public.hermana_participants where id = p_participant_id and active) then
    raise exception 'participant not found';
  end if;
  delete from public.hermana_wishlists where participant_id = p_participant_id;
  delete from hermana_private.identities where participant_id = p_participant_id;
  delete from public.hermana_participants where id = p_participant_id;
end
$$;

create function hermana_private.set_attendance_for(p_id uuid, p_attending boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_authorized boolean;
begin
  if p_attending is null then raise exception 'attendance response required'; end if;
  select draw_authorized into v_authorized from public.hermana_app_settings where id for update;
  if v_authorized then raise exception 'attendance is locked'; end if;
  update public.hermana_participants set
    attendance_confirmed_at = case when p_attending is true then pg_catalog.now() else null end,
    excluded_at = case when p_attending is false then pg_catalog.now() else null end
    where id = p_id and active;
  if not found then raise exception 'participant not found'; end if;
end
$$;

create function public.hermana_admin_set_attendance(p_participant_id uuid, p_attending boolean)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  perform hermana_private.set_attendance_for(p_participant_id, p_attending);
end
$$;

create function public.hermana_set_attendance(p_attending boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_id uuid;
begin
  v_id := hermana_private.current_participant_id();
  if v_id is null then raise exception 'participant required'; end if;
  perform hermana_private.set_attendance_for(v_id, p_attending);
end
$$;

create function public.hermana_authorize_draw()
returns void language plpgsql security definer set search_path = ''
as $$
declare v_authorized boolean; v_count bigint;
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  select draw_authorized into v_authorized from public.hermana_app_settings where id for update;
  if v_authorized then raise exception 'draw already authorized'; end if;
  if exists (select 1 from public.hermana_participants p
             where p.active and p.attendance_confirmed_at is null and p.excluded_at is null) then
    raise exception 'attendance is pending';
  end if;
  select pg_catalog.count(*) into v_count from public.hermana_participants p
    where p.active and p.attendance_confirmed_at is not null;
  if v_count < 2 then raise exception 'at least two attending participants required'; end if;
  update public.hermana_app_settings set draw_authorized = true where id;
end
$$;

create function public.hermana_create_draw()
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_authorized boolean; v_created boolean; v_givers uuid[]; v_recipients uuid[];
  v_count integer; v_attempt integer; v_valid boolean;
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  select draw_authorized, draw_created into v_authorized, v_created
    from public.hermana_app_settings where id for update;
  if not v_authorized or v_created then raise exception 'draw is not available'; end if;
  select pg_catalog.array_agg(p.id order by p.id) into v_givers
    from public.hermana_participants p where p.active and p.attendance_confirmed_at is not null;
  v_count := coalesce(pg_catalog.array_length(v_givers, 1), 0);
  if v_count < 2 then raise exception 'at least two attending participants required'; end if;
  -- Rejection sampling over cryptographically random UUID order yields a uniform derangement.
  for v_attempt in 1..1024 loop
    select pg_catalog.array_agg(x.id order by pg_catalog.gen_random_uuid()) into v_recipients
      from pg_catalog.unnest(v_givers) as x(id);
    select not exists (select 1 from pg_catalog.generate_subscripts(v_givers, 1) s
                       where v_givers[s] = v_recipients[s]) into v_valid;
    exit when v_valid;
  end loop;
  if not v_valid then raise exception 'unable to generate draw'; end if;
  insert into public.hermana_assignments (giver_id, recipient_id)
    select v_givers[s], v_recipients[s] from pg_catalog.generate_subscripts(v_givers, 1) s;
  update public.hermana_app_settings set draw_created = true where id;
end
$$;

revoke all on function hermana_private.set_attendance_for(uuid, boolean) from public, anon, authenticated;
revoke all on function public.hermana_claim_current_participant() from public, anon, authenticated;
revoke all on function public.hermana_admin_roster() from public, anon, authenticated;
revoke all on function public.hermana_admin_add_participant(text, text) from public, anon, authenticated;
revoke all on function public.hermana_admin_remove_participant(uuid) from public, anon, authenticated;
revoke all on function public.hermana_admin_set_attendance(uuid, boolean) from public, anon, authenticated;
revoke all on function public.hermana_set_attendance(boolean) from public, anon, authenticated;
revoke all on function public.hermana_authorize_draw() from public, anon, authenticated;
revoke all on function public.hermana_create_draw() from public, anon, authenticated;
grant execute on function public.hermana_claim_current_participant(), public.hermana_admin_roster(),
  public.hermana_admin_add_participant(text, text), public.hermana_admin_remove_participant(uuid),
  public.hermana_admin_set_attendance(uuid, boolean), public.hermana_set_attendance(boolean),
  public.hermana_authorize_draw(), public.hermana_create_draw() to authenticated;

commit;
