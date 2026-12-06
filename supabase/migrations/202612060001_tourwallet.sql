begin;

create table public.tw_trips (
  id uuid primary key,
  owner uuid not null,
  code text not null unique check (code ~ '^[A-Z0-9]{12}$'),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table public.tw_members (
  trip_id uuid not null references public.tw_trips on delete cascade,
  user_id uuid not null,
  primary key (trip_id, user_id)
);

create table public.tw_operations (
  trip_id uuid not null references public.tw_trips on delete cascade,
  operation_id uuid not null,
  actor uuid not null,
  primary key (trip_id, operation_id)
);

alter table public.tw_trips enable row level security;
alter table public.tw_members enable row level security;
alter table public.tw_operations enable row level security;
revoke all on public.tw_trips, public.tw_members, public.tw_operations from anon, authenticated;
grant select on public.tw_trips, public.tw_members to authenticated;
create policy "Read own memberships" on public.tw_members for select to authenticated using (user_id = (select auth.uid()));
create policy "Read joined trips" on public.tw_trips for select to authenticated
  using (exists (select 1 from public.tw_members m where m.trip_id = id and m.user_id = (select auth.uid())));

create or replace function public.tw_put_item(items jsonb, new_item jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_agg(item), '[]'::jsonb) || jsonb_build_array(new_item)
  from jsonb_array_elements(items) item where item->>'id' <> new_item->>'id';
$$;

create or replace function public.tw_drop_item(items jsonb, item_id text) returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_agg(item), '[]'::jsonb)
  from jsonb_array_elements(items) item where item->>'id' <> item_id;
$$;

create or replace function public.tw_member_net(trip jsonb, member_id text) returns bigint
language sql immutable set search_path = ''
as $$
  select coalesce((
    select sum(case when expense->>'payer' = member_id then (expense->>'amount')::bigint else 0 end
      - coalesce((expense->'shares'->>member_id)::bigint, 0))
    from jsonb_array_elements(trip->'expenses') expense where expense->>'kind' = 'shared'
  ), 0)::bigint + coalesce((
    select sum(case when payment->>'from' = member_id then (payment->>'amount')::bigint
      when payment->>'to' = member_id then -(payment->>'amount')::bigint else 0 end)
    from jsonb_array_elements(trip->'payments') payment where payment->>'kind' = 'settlement' and payment->>'status' = 'confirmed'
  ), 0)::bigint;
$$;

create or replace function public.tw_check_payment(trip jsonb, value jsonb, exclude_id text default '') returns void
language plpgsql immutable set search_path = ''
as $$
declare
  payer text := value->>'from';
  recipient text := value->>'to';
  amount bigint := (value->>'amount')::bigint;
  kind text := value->>'kind';
  remaining bigint;
  recipient_remaining bigint;
begin
  if amount is null or amount <= 0 or kind is null or kind not in ('advance', 'settlement')
    or not exists(select 1 from jsonb_array_elements(trip->'members') m where m->>'id' = payer)
    or not exists(select 1 from jsonb_array_elements(trip->'members') m where m->>'id' = recipient)
  then raise exception 'Invalid payment details'; end if;

  if kind = 'advance' then
    if recipient is distinct from trip->>'owner' then raise exception 'Advances go to the organizer'; end if;
    select (trip->>'contribution')::bigint - coalesce(sum((p->>'amount')::bigint), 0)::bigint
      into remaining from jsonb_array_elements(trip->'payments') p
      where p->>'kind' = 'advance' and p->>'from' = payer and p->>'id' <> exclude_id;
  else
    if payer = recipient then raise exception 'Settlement requires two members'; end if;
    select -public.tw_member_net(trip, payer) - coalesce(sum((p->>'amount')::bigint), 0)::bigint
      into remaining from jsonb_array_elements(trip->'payments') p
      where p->>'kind' = 'settlement' and p->>'from' = payer and p->>'status' = 'reported' and p->>'id' <> exclude_id;
    select public.tw_member_net(trip, recipient) - coalesce(sum((p->>'amount')::bigint), 0)::bigint
      into recipient_remaining from jsonb_array_elements(trip->'payments') p
      where p->>'kind' = 'settlement' and p->>'to' = recipient and p->>'status' = 'reported' and p->>'id' <> exclude_id;
    remaining := least(remaining, recipient_remaining);
  end if;
  if amount > remaining then raise exception 'Payment exceeds the outstanding balance'; end if;
end;
$$;

create or replace function public.tw_join(invite text, display_name text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  current_trip public.tw_trips%rowtype;
  member jsonb;
begin
  if caller is null then raise exception 'Sign in as a guest first'; end if;
  if display_name is null or length(trim(display_name)) not between 1 and 50 then raise exception 'Enter your display name'; end if;
  select * into current_trip from public.tw_trips where code = upper(trim(invite)) for update;
  if not found then raise exception 'Invite code was not found'; end if;
  if exists (select 1 from public.tw_members where trip_id = current_trip.id and user_id = caller) then return current_trip.data; end if;
  if (current_trip.data->>'completed')::boolean then raise exception 'This trip is complete'; end if;
  if jsonb_array_length(current_trip.data->'members') >= 100 then raise exception 'This trip is full'; end if;
  member := jsonb_build_object('id', caller, 'name', trim(display_name));
  insert into public.tw_members values (current_trip.id, caller);
  update public.tw_trips set data = jsonb_set(data, '{members}', data->'members' || jsonb_build_array(member)), updated_at = now()
    where id = current_trip.id returning data into current_trip.data;
  return current_trip.data;
end;
$$;

create or replace function public.tw_apply(trip_id uuid, operation_id uuid, action jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  actor text := caller::text;
  current_trip public.tw_trips%rowtype;
  trip jsonb;
  operation text := action->>'type';
  payload jsonb := action->'value';
  existing jsonb;
  owner boolean;
  item_id text;
  member jsonb;
begin
  if caller is null then raise exception 'Sign in as a guest first'; end if;
  if operation is null or pg_column_size(action) > 64000 then raise exception 'Invalid trip update'; end if;
  perform pg_advisory_xact_lock(hashtextextended(trip_id::text, 0));
  select * into current_trip from public.tw_trips t where t.id = trip_id for update;
  if found then
    if not exists (select 1 from public.tw_members m where m.trip_id = tw_apply.trip_id and m.user_id = caller) then raise exception 'Join this trip first'; end if;
    if exists(select 1 from public.tw_operations o where o.trip_id = tw_apply.trip_id and o.operation_id = tw_apply.operation_id and o.actor = caller) then return; end if;
  elsif operation <> 'create' then raise exception 'Trip not found'; end if;

  if operation in ('trip', 'create') then
    if coalesce(length(trim(payload->>'name')), 0) not between 1 and 64 or coalesce(length(trim(payload->>'destination')), 0) not between 1 and 80
      or coalesce((payload->>'budget')::bigint, 0) not between 1 and 99999999999
      or coalesce((payload->>'emergency')::bigint, -1) not between 0 and (payload->>'budget')::bigint
      or coalesce((payload->>'contribution')::bigint, -1) not between 0 and 99999999999
      or coalesce((payload->>'end')::date - (payload->>'start')::date, -1) not between 0 and 364
      or coalesce(payload->>'image', '') not in ('ooty-banner', 'munnar', 'goa')
      or jsonb_typeof(payload->'completed') is distinct from 'boolean'
    then raise exception 'Invalid trip details'; end if;
  end if;

  if operation = 'create' then
    if current_trip.id is not null then raise exception 'Trip already exists'; end if;
    member := payload->'members'->0;
    if coalesce(length(trim(member->>'name')), 0) not between 1 and 50 then raise exception 'Enter your display name'; end if;
    trip := jsonb_build_object('id', trip_id, 'owner', caller, 'code', payload->>'code', 'name', payload->'name',
      'destination', payload->'destination', 'budget', payload->'budget', 'emergency', payload->'emergency', 'contribution', payload->'contribution',
      'start', payload->'start', 'end', payload->'end', 'image', payload->'image', 'completed', false,
      'members', jsonb_build_array(jsonb_build_object('id', caller, 'name', member->'name')), 'expenses', '[]'::jsonb, 'payments', '[]'::jsonb, 'plan', '[]'::jsonb);
    insert into public.tw_trips(id, owner, code, data) values (trip_id, caller, payload->>'code', trip);
    insert into public.tw_members values (trip_id, caller);
    insert into public.tw_operations values (trip_id, operation_id, caller);
    return;
  end if;

  trip := current_trip.data;
  owner := current_trip.owner = caller;
  item_id := coalesce(payload->>'id', action->>'value');

  if operation = 'trip' then
    if not owner then raise exception 'Only the organizer can edit the trip'; end if;
    trip := trip || jsonb_build_object('name', payload->'name', 'destination', payload->'destination', 'budget', payload->'budget',
      'emergency', payload->'emergency', 'contribution', payload->'contribution', 'start', payload->'start', 'end', payload->'end',
      'image', payload->'image', 'completed', payload->'completed');
  elsif operation in ('expense', 'delete_expense') then
    select item into existing from jsonb_array_elements(trip->'expenses') item where item->>'id' = item_id;
    if not owner and (coalesce(existing->>'payer', actor) <> actor
      or operation = 'expense' and payload->>'payer' is distinct from actor) then raise exception 'Only the payer or organizer can change this expense'; end if;
    if operation = 'delete_expense' then
      trip := jsonb_set(trip, '{expenses}', public.tw_drop_item(trip->'expenses', item_id));
    else
      if coalesce(length(trim(payload->>'title')), 0) not between 1 and 80
        or coalesce(payload->>'kind', '') not in ('shared', 'personal', 'fund')
        or coalesce(payload->>'method', '') not in ('equal', 'selected', 'custom', 'percentage')
        or coalesce(payload->>'category', '') not in ('Transport', 'Accommodation', 'Food & dining', 'Activities', 'Shopping', 'Other')
        or coalesce((payload->>'amount')::bigint, 0) not between 1 and 99999999999
        or coalesce(payload->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$'
        or jsonb_typeof(payload->'shares') is distinct from 'object'
        or payload->>'id' is null or length(payload->>'id') > 50
        or not exists(select 1 from jsonb_array_elements(trip->'members') m where m->>'id' = payload->>'payer')
        or exists(select 1 from jsonb_each_text(payload->'shares') s where s.value is null or s.value !~ '^[0-9]{1,11}$'
          or not exists(select 1 from jsonb_array_elements(trip->'members') m where m->>'id' = s.key))
        or (select coalesce(sum(s.value::bigint), 0) from jsonb_each_text(payload->'shares') s) <> (payload->>'amount')::bigint
        or payload->>'kind' = 'personal' and (payload->'shares'->>(payload->>'payer'))::bigint is distinct from (payload->>'amount')::bigint
        or payload->'receipt'->>'path' is not null and split_part(payload->'receipt'->>'path','/',1) <> trip_id::text
      then raise exception 'Invalid expense details'; end if;
      trip := jsonb_set(trip, '{expenses}', public.tw_put_item(trip->'expenses', payload));
    end if;
  elsif operation in ('activity', 'delete_activity') then
    if operation = 'delete_activity' then
      trip := jsonb_set(trip, '{plan}', public.tw_drop_item(trip->'plan', item_id));
    else
      if coalesce(length(trim(payload->>'title')), 0) not between 1 and 80
        or coalesce((payload->>'day')::int, 0) not between 1 and ((trip->>'end')::date - (trip->>'start')::date + 1)
        or coalesce((payload->>'cost')::bigint, -1) not between 0 and 99999999999
        or coalesce(payload->>'kind', '') not in ('Activity', 'Hotel', 'Transport')
        or coalesce(payload->>'time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        or jsonb_typeof(payload->'done') is distinct from 'boolean' or payload->>'id' is null
      then raise exception 'Invalid itinerary item'; end if;
      trip := jsonb_set(trip, '{plan}', public.tw_put_item(trip->'plan', payload));
    end if;
  elsif operation = 'profile' then
    if payload->>'id' is distinct from actor or coalesce(length(trim(payload->>'name')), 0) not between 1 and 50
      or (coalesce(payload->>'upi','') <> '' and payload->>'upi' !~ '^[A-Za-z0-9._-]{2,128}@[A-Za-z0-9.-]{2,64}$')
      or payload->'qr'->>'path' is not null and split_part(payload->'qr'->>'path','/',1) <> trip_id::text
    then raise exception 'Invalid member profile'; end if;
    trip := jsonb_set(trip, '{members}', public.tw_put_item(trip->'members', payload));
  elsif operation = 'report' then
    if payload->>'id' is null or payload->>'method' is null or payload->>'method' not in ('upi', 'cash', 'opening')
      or exists(select 1 from jsonb_array_elements(trip->'payments') p where p->>'id' = item_id)
    then raise exception 'Invalid payment report'; end if;
    if payload->>'method' = 'opening' then
      if not owner or payload->>'from' is distinct from actor or payload->>'to' is distinct from actor
        or payload->>'kind' is distinct from 'advance' or payload->>'status' is distinct from 'confirmed'
      then raise exception 'Only the organizer can record their own funding'; end if;
    elsif payload->>'status' is distinct from 'reported' or
      (payload->>'from' is distinct from actor and (payload->>'to' is distinct from actor or payload->>'method' <> 'cash'))
    then raise exception 'Only the sender or cash recipient can submit a report'; end if;
    perform public.tw_check_payment(trip, payload);
    trip := jsonb_set(trip, '{payments}', public.tw_put_item(trip->'payments', payload));
  elsif operation in ('confirm', 'withdraw') then
    select item into existing from jsonb_array_elements(trip->'payments') item where item->>'id' = item_id;
    if existing->>'status' is distinct from 'reported' then raise exception 'This report is no longer pending'; end if;
    if operation = 'confirm' then
      if existing->>'to' <> actor then raise exception 'Only the recipient can confirm receipt'; end if;
      perform public.tw_check_payment(trip, existing, item_id);
      trip := jsonb_set(trip, '{payments}', public.tw_put_item(trip->'payments', jsonb_set(existing, '{status}', '"confirmed"')));
    else
      if actor not in (existing->>'from', existing->>'to') then raise exception 'Only a payment participant can withdraw it'; end if;
      trip := jsonb_set(trip, '{payments}', public.tw_drop_item(trip->'payments', item_id));
    end if;
  else raise exception 'Unknown trip operation';
  end if;

  update public.tw_trips set data = trip, updated_at = now() where id = trip_id;
  insert into public.tw_operations values (trip_id, operation_id, caller);
end;
$$;

revoke all on function public.tw_put_item(jsonb, jsonb), public.tw_drop_item(jsonb, text),
  public.tw_member_net(jsonb, text), public.tw_check_payment(jsonb, jsonb, text),
  public.tw_join(text, text), public.tw_apply(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.tw_join(text, text), public.tw_apply(uuid, uuid, jsonb) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tourwallet-files', 'tourwallet-files', false, 2097152, array['image/png','image/jpeg','image/webp','application/pdf']);

create policy "Read joined trip files" on storage.objects for select to authenticated using
  (bucket_id = 'tourwallet-files' and exists(
    select 1 from public.tw_members m where m.user_id = (select auth.uid()) and m.trip_id::text = (storage.foldername(name))[1]));
create policy "Add own trip files" on storage.objects for insert to authenticated with check
  (bucket_id = 'tourwallet-files' and (storage.foldername(name))[2] = (select auth.uid())::text and exists(
    select 1 from public.tw_members m where m.user_id = (select auth.uid()) and m.trip_id::text = (storage.foldername(name))[1]));
create policy "Update own trip files" on storage.objects for update to authenticated using
  (bucket_id = 'tourwallet-files' and (storage.foldername(name))[2] = (select auth.uid())::text and exists(
    select 1 from public.tw_members m where m.user_id = (select auth.uid()) and m.trip_id::text = (storage.foldername(name))[1]))
with check
  (bucket_id = 'tourwallet-files' and (storage.foldername(name))[2] = (select auth.uid())::text and exists(
    select 1 from public.tw_members m where m.user_id = (select auth.uid()) and m.trip_id::text = (storage.foldername(name))[1]));

alter publication supabase_realtime add table public.tw_trips;

commit;
