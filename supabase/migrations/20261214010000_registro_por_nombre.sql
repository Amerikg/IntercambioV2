begin;

create table hermana_private.registration_requests (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  participant_id uuid not null references public.hermana_participants(id) on delete cascade,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  email text not null,
  created_at timestamptz not null default pg_catalog.now()
);
alter table hermana_private.registration_requests enable row level security;
revoke all on hermana_private.registration_requests from public, anon, authenticated;

create function public.hermana_available_names()
returns table (id uuid, name text)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.name
  from public.hermana_participants p
  where exists (select 1 from auth.users u where u.id = auth.uid() and u.email_confirmed_at is not null)
    and p.active
    and not exists (select 1 from hermana_private.identities i where i.participant_id = p.id)
    and not (select draw_authorized from public.hermana_app_settings where id)
  order by p.name, p.id
$$;

create function public.hermana_request_registration(p_participant_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_uid uuid := auth.uid(); v_email text; v_authorized boolean;
begin
  select pg_catalog.lower(pg_catalog.btrim(email)) into v_email
    from auth.users where id = v_uid and email_confirmed_at is not null;
  if v_uid is null or v_email is null or v_email = '' then
    raise exception 'Se requiere una cuenta con correo verificado.';
  end if;
  select draw_authorized into v_authorized from public.hermana_app_settings where id for update;
  if v_authorized then raise exception 'El registro ya está cerrado.'; end if;
  if exists (select 1 from hermana_private.identities where user_id = v_uid) then
    raise exception 'Esta cuenta ya está vinculada.';
  end if;
  if not exists (select 1 from public.hermana_participants p where p.id = p_participant_id and p.active)
     or exists (select 1 from hermana_private.identities where participant_id = p_participant_id or email = v_email) then
    raise exception 'El nombre o correo ya no está disponible. Contacta a administración.';
  end if;
  insert into hermana_private.registration_requests (participant_id, user_id, email)
    values (p_participant_id, v_uid, v_email)
    on conflict (user_id) do update
      set participant_id = excluded.participant_id, email = excluded.email, created_at = pg_catalog.now();
end
$$;

create function public.hermana_my_registration_request()
returns table (participant_id uuid, name text)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.name from hermana_private.registration_requests r
  join public.hermana_participants p on p.id = r.participant_id
  where r.user_id = auth.uid()
$$;

create function public.hermana_admin_registration_requests()
returns table (id uuid, name text, email text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  return query select r.id, p.name, r.email from hermana_private.registration_requests r
    join public.hermana_participants p on p.id = r.participant_id
    order by r.created_at, r.id;
end
$$;

create function public.hermana_admin_resolve_registration(p_request_id uuid, p_approve boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_request hermana_private.registration_requests%rowtype; v_authorized boolean;
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  if p_approve is null then raise exception 'Se requiere una respuesta.'; end if;
  select draw_authorized into v_authorized from public.hermana_app_settings where id for update;
  if v_authorized then raise exception 'El registro ya está cerrado.'; end if;
  select * into v_request from hermana_private.registration_requests where id = p_request_id;
  if not found then raise exception 'La solicitud ya no está pendiente.'; end if;
  if p_approve then
    if not exists (select 1 from auth.users u where u.id = v_request.user_id
      and u.email_confirmed_at is not null
      and pg_catalog.lower(pg_catalog.btrim(u.email)) = v_request.email) then
      raise exception 'El correo de la solicitud ya no está verificado.';
    end if;
    if not exists (select 1 from public.hermana_participants p where p.id = v_request.participant_id and p.active)
       or exists (select 1 from hermana_private.identities i
                  where i.participant_id = v_request.participant_id or i.user_id = v_request.user_id
                     or i.email = v_request.email) then
      raise exception 'El nombre o correo ya no está disponible.';
    end if;
    insert into hermana_private.identities (participant_id, user_id, email)
      values (v_request.participant_id, v_request.user_id, v_request.email);
    delete from hermana_private.registration_requests where participant_id = v_request.participant_id;
  else
    delete from hermana_private.registration_requests where id = p_request_id;
  end if;
end
$$;

create function public.hermana_admin_add_name(p_name text)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare v_id uuid; v_authorized boolean;
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  select draw_authorized into v_authorized from public.hermana_app_settings where id for update;
  if v_authorized then raise exception 'roster is locked'; end if;
  if p_name is null or pg_catalog.length(pg_catalog.btrim(p_name)) not between 1 and 80 then
    raise exception 'Escribe un nombre de hasta 80 caracteres.';
  end if;
  if exists (select 1 from public.hermana_participants p
             where p.active and pg_catalog.lower(pg_catalog.btrim(p.name)) = pg_catalog.lower(pg_catalog.btrim(p_name))) then
    raise exception 'Ese nombre ya existe. Añade un apellido para distinguirlo.';
  end if;
  insert into public.hermana_participants (name) values (pg_catalog.btrim(p_name)) returning id into v_id;
  return v_id;
end
$$;

create or replace function public.hermana_admin_roster()
returns table (id uuid, name text, email text, attendance_confirmed_at timestamptz,
               excluded_at timestamptz, active boolean, user_id uuid)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not hermana_private.is_admin() then raise exception 'administrator required'; end if;
  return query select p.id, p.name, i.email, p.attendance_confirmed_at, p.excluded_at, p.active, i.user_id
    from public.hermana_participants p left join hermana_private.identities i on i.participant_id = p.id
    order by p.name, p.id;
end
$$;

create or replace function public.hermana_authorize_draw()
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
  if exists (
    select 1 from public.hermana_participants p
    where p.active and p.attendance_confirmed_at is not null
      and not exists (
        select 1 from hermana_private.identities i
        join auth.users u on u.id = i.user_id and u.email_confirmed_at is not null
          and pg_catalog.lower(pg_catalog.btrim(u.email)) = i.email
        where i.participant_id = p.id
      )
  ) then raise exception 'Todos los asistentes deben tener una cuenta verificada y aprobada.'; end if;
  update public.hermana_app_settings set draw_authorized = true where id;
  delete from hermana_private.registration_requests;
end
$$;

revoke all on function public.hermana_available_names(), public.hermana_request_registration(uuid),
  public.hermana_my_registration_request(), public.hermana_admin_registration_requests(),
  public.hermana_admin_resolve_registration(uuid, boolean), public.hermana_admin_add_name(text)
  from public, anon, authenticated;
grant execute on function public.hermana_available_names(), public.hermana_request_registration(uuid),
  public.hermana_my_registration_request(), public.hermana_admin_registration_requests(),
  public.hermana_admin_resolve_registration(uuid, boolean), public.hermana_admin_add_name(text)
  to authenticated;

commit;
