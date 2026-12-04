begin;

alter table public.event_sessions
  add column operational_revision integer not null default 0,
  add column canceled_at timestamptz;
alter table public.payment_attempts add column accepted_refund_policy jsonb;
alter table public.bookings add column accepted_refund_policy jsonb;
alter table public.tickets drop constraint tickets_status_check;
alter table public.tickets add constraint tickets_status_check
  check (status in ('valid', 'refund_pending', 'canceled'));

create table private.refund_policies (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references public.events(id),
  version integer not null check (version > 0),
  cutoff_hours integer not null check (cutoff_hours between 0 and 8760),
  refund_percent integer not null check (refund_percent between 0 and 100),
  actor_id uuid references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct (event_id, version)
);
insert into private.refund_policies(event_id, version, cutoff_hours, refund_percent)
values (null, 1, 24, 100);

create table private.post_purchase_settings (
  singleton boolean primary key default true check (singleton),
  offer_minutes integer not null default 10 check (offer_minutes between 1 and 60),
  reminder_hours integer not null default 24 check (reminder_hours between 1 and 720)
);
insert into private.post_purchase_settings default values;

create table private.session_operations (
  id uuid primary key,
  event_id uuid not null references public.events(id),
  session_id uuid references public.event_sessions(id),
  action text not null check (action in ('cancel', 'reschedule')),
  actor_id uuid not null references auth.users(id),
  reason text not null check (length(reason) between 1 and 1000),
  request jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);

create table private.session_changes (
  id uuid primary key default gen_random_uuid(),
  operation_id uuid not null references private.session_operations(id),
  session_id uuid not null references public.event_sessions(id),
  revision integer not null,
  old_start timestamptz not null,
  old_end timestamptz,
  new_start timestamptz,
  new_end timestamptz,
  unique (session_id, revision)
);

create table private.schedule_decisions (
  change_id uuid not null references private.session_changes(id),
  booking_id uuid not null references public.bookings(id),
  state text not null default 'pending' check (state in ('pending', 'accepted', 'declined', 'superseded')),
  decided_at timestamptz,
  actor_id uuid references auth.users(id),
  primary key (change_id, booking_id)
);
create index schedule_decisions_booking on private.schedule_decisions(booking_id);

create table private.legacy_refund_reviews (
  booking_id uuid primary key references public.bookings(id),
  requested_by uuid not null references auth.users(id),
  requested_at timestamptz not null default clock_timestamp(),
  state text not null default 'pending' check (state in ('pending', 'approved', 'rejected')),
  decided_by uuid references auth.users(id),
  decided_at timestamptz,
  note text,
  terms jsonb
);

create table private.refunds (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id),
  payment_id uuid not null references public.payment_attempts(id),
  request_key uuid not null,
  actor_id uuid not null references auth.users(id),
  reason text not null check (reason in ('voluntary', 'organizer_cancel', 'declined_reschedule')),
  state text not null default 'processing' check (state in ('processing', 'succeeded', 'failed', 'uncertain')),
  provider text not null check (provider in ('demo', 'none')),
  amount_minor bigint not null check (amount_minor >= 0),
  terms jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (booking_id, request_key)
);
create index refunds_open on private.refunds(updated_at, id)
  where state in ('processing', 'uncertain');
create table private.refund_items (
  refund_id uuid not null references private.refunds(id),
  ticket_id uuid not null references public.tickets(id),
  amount_minor bigint not null check (amount_minor >= 0),
  primary key (refund_id, ticket_id)
);
create table private.refund_history (
  id bigint generated always as identity primary key,
  refund_id uuid not null references private.refunds(id),
  actor_id uuid references auth.users(id),
  source text not null check (source in ('customer', 'provider', 'admin', 'system')),
  state text not null check (state in ('processing', 'succeeded', 'failed', 'uncertain')),
  provider_reference uuid unique,
  detail text,
  created_at timestamptz not null default clock_timestamp()
);
create index refund_history_refund on private.refund_history(refund_id, id);

create table private.waitlist_entries (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users(id),
  event_id uuid not null references public.events(id),
  session_id uuid not null,
  category_id uuid not null,
  quantity integer not null check (quantity between 1 and 20),
  state text not null default 'queued'
    check (state in ('queued', 'offered', 'accepted', 'declined', 'expired', 'closed')),
  booking_id uuid unique references public.bookings(id),
  created_at timestamptz not null default clock_timestamp(),
  deadline timestamptz,
  foreign key (session_id, event_id) references public.event_sessions(id, event_id),
  foreign key (category_id, event_id) references public.event_ticket_categories(id, event_id)
);
create unique index active_waitlist_customer on private.waitlist_entries(customer_id, session_id, category_id)
  where state in ('queued', 'offered');
create index waitlist_priority on private.waitlist_entries(session_id, created_at, id)
  where state in ('queued', 'offered');
create index waitlist_customer on private.waitlist_entries(customer_id, created_at desc, id);
create index bookings_pending_event on public.bookings(event_id, expires_at) where state = 'pending';

create table private.notification_jobs (
  id uuid primary key default gen_random_uuid(),
  recipient uuid not null references auth.users(id),
  event_id uuid not null references public.events(id),
  session_id uuid not null references public.event_sessions(id),
  occurrence text not null,
  kind text not null check (kind in ('purchase', 'reminder', 'cancellation', 'reschedule', 'refund', 'offer', 'offer_closed')),
  channel text not null default 'in_app' check (channel = 'in_app'),
  booking_id uuid references public.bookings(id),
  waitlist_id uuid references private.waitlist_entries(id),
  revision integer,
  title text not null,
  message text not null,
  state text not null default 'queued' check (state in ('queued', 'delivered', 'suppressed', 'failed')),
  attempts integer not null default 0,
  run_at timestamptz not null,
  completed_at timestamptz,
  unique (recipient, occurrence, kind, channel)
);
create index notification_queue on private.notification_jobs(run_at, id) where state = 'queued';
create index notification_session_pending on private.notification_jobs(session_id, revision)
  where state = 'queued' and kind = 'reminder';
create table private.notification_attempts (
  job_id uuid not null references private.notification_jobs(id),
  attempt integer not null,
  outcome text not null check (outcome in ('delivered', 'retry', 'failed', 'suppressed')),
  error_code text,
  created_at timestamptz not null default clock_timestamp(),
  primary key (job_id, attempt)
);
create table private.notification_inbox (
  job_id uuid primary key references private.notification_jobs(id),
  recipient uuid not null references auth.users(id),
  delivered_at timestamptz not null default clock_timestamp(),
  read_at timestamptz
);
create index inbox_owner on private.notification_inbox(recipient, delivered_at desc, job_id);

-- New data is private to the workflow. Public RPCs are invokers.
revoke all on private.refund_policies, private.post_purchase_settings, private.session_operations,
  private.session_changes, private.schedule_decisions, private.legacy_refund_reviews, private.refunds,
  private.refund_items, private.refund_history, private.waitlist_entries, private.notification_jobs,
  private.notification_attempts, private.notification_inbox from public, anon, authenticated, service_role;

create function private.require_customer() returns void
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_role('customer') then
    raise exception 'Customer access required.' using errcode = '42501';
  end if;
end;
$$;

create function private.require_admin() returns void
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_role('admin') then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
end;
$$;

create function private.lock_session(p_session uuid) returns public.event_sessions
language plpgsql set search_path = '' as $$
declare
  s public.event_sessions;
begin
  select * into s from public.event_sessions where id = p_session;
  if not found then raise exception 'Session unavailable.' using errcode = 'P0002'; end if;
  perform 1 from public.events where id = s.event_id for update;
  select * into s from public.event_sessions where id = p_session;
  return s;
end;
$$;

create function private.policy_document(p private.refund_policies) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'version', p.version, 'cutoff_hours', p.cutoff_hours,
    'refund_percent', p.refund_percent, 'demo_default', p.event_id is null
  )
$$;

create function private.current_refund_policy(p_event uuid) returns jsonb
language sql stable set search_path = '' as $$
  select private.policy_document(p)
  from private.refund_policies p
  where p.event_id = p_event or p.event_id is null
  order by (p.event_id is null), p.version desc limit 1
$$;

create function private.enqueue_notice(
  p_recipient uuid, p_event uuid, p_session uuid, p_occurrence text, p_kind text,
  p_booking uuid, p_waitlist uuid, p_revision integer, p_title text, p_message text,
  p_at timestamptz default clock_timestamp()
) returns void language sql set search_path = '' as $$
  insert into private.notification_jobs
    (recipient, event_id, session_id, occurrence, kind, booking_id, waitlist_id, revision, title, message, run_at)
  values
    (p_recipient, p_event, p_session, p_occurrence, p_kind, p_booking, p_waitlist, p_revision, p_title, p_message, p_at)
  on conflict (recipient, occurrence, kind, channel) do nothing
$$;

create function private.enqueue_reminder(b public.bookings, s public.event_sessions)
returns void language sql set search_path = '' as $$
  select private.enqueue_notice(
    b.customer_id, b.event_id, b.session_id, b.id::text || ':' || s.operational_revision, 'reminder',
    b.id, null, s.operational_revision, 'Attendance reminder', coalesce(b.confirmed_event_title, 'Your session') || ' is coming up.',
    s.starts_at - make_interval(hours => settings.reminder_hours)
  )
  from private.post_purchase_settings settings
  where s.canceled_at is null and s.starts_at > clock_timestamp()
$$;

create function private.purchase_completed() returns trigger
language plpgsql set search_path = '' as $$
declare s public.event_sessions;
begin
  select a.accepted_refund_policy into new.accepted_refund_policy
  from public.payment_attempts a where a.booking_id = new.id and a.state = 'succeeded';
  select * into s from public.event_sessions where id = new.session_id;
  perform private.enqueue_notice(new.customer_id, new.event_id, new.session_id, new.id::text,
    'purchase', new.id, null, s.operational_revision, 'Purchase confirmed',
    'Your tickets for ' || coalesce(new.confirmed_event_title, 'the event') || ' are ready.');
  perform private.enqueue_reminder(new, s);
  return new;
end;
$$;
create trigger purchase_completed before update of state on public.bookings
for each row when (old.state is distinct from new.state and new.state = 'confirmed')
execute function private.purchase_completed();

create function private.item_allocation(i public.booking_items, b public.bookings, p_now timestamptz)
returns integer language sql stable set search_path = '' as $$
  select case b.state
    when 'confirmed' then (select count(*)::integer from public.tickets t where t.item_id = i.id and t.status <> 'canceled')
    when 'pending' then case when b.expires_at > p_now then i.quantity else 0 end
    else 0
  end
$$;

create function private.free_seats(p_session uuid, p_category uuid, p_now timestamptz, p_limit integer)
returns uuid[] language sql stable set search_path = '' as $$
  select coalesce(array_agg(candidate.id order by candidate.row_index, candidate.seat_number, candidate.id), '{}'::uuid[])
  from (
    select st.id, st.row_index, st.seat_number from public.event_seats st where st.category_id = p_category
      and not exists (
        select 1 from public.booking_items i join public.bookings b on b.id = i.booking_id
        where i.seat_id = st.id and b.session_id = p_session and private.item_allocation(i, b, p_now) > 0
      )
    order by st.row_index, st.seat_number, st.id limit p_limit
  ) candidate
$$;

create function private.ga_remaining(p_session uuid, p_category uuid, p_now timestamptz)
returns integer language sql stable set search_path = '' as $$
  select greatest(0, c.capacity - coalesce((
    select sum(private.item_allocation(i, b, p_now))
    from public.booking_items i join public.bookings b on b.id = i.booking_id
    where i.category_id = c.id and b.session_id = p_session
  ), 0))::integer
  from public.event_ticket_categories c where c.id = p_category
$$;

create function private.insert_hold(
  p_customer uuid, p_event uuid, p_session uuid, p_key uuid, p_request jsonb,
  p_seats uuid[], p_ga jsonb, p_deadline timestamptz
) returns uuid language plpgsql set search_path = '' as $$
declare booking uuid;
begin
  insert into public.bookings(customer_id, event_id, session_id, idempotency_key, request, expires_at, total_minor)
  values (p_customer, p_event, p_session, p_key, p_request, p_deadline, 0)
  returning id into booking;
  insert into public.booking_items(booking_id, category_id, seat_id, label, category_name, quantity, unit_price_minor)
  select booking, c.id, st.id, st.section || ' ' || st.label, c.name, 1, c.price_minor
  from public.event_seats st join public.event_ticket_categories c on c.id = st.category_id
  where st.id = any(p_seats);
  insert into public.booking_items(booking_id, category_id, label, category_name, quantity, unit_price_minor)
  select booking, c.id, c.name, c.name, (x->>'quantity')::integer, c.price_minor
  from jsonb_array_elements(p_ga) x join public.event_ticket_categories c on c.id = (x->>'category_id')::uuid;
  update public.bookings set total_minor = (
    select sum(i.quantity * i.unit_price_minor) from public.booking_items i where i.booking_id = booking
  ) where id = booking;
  return booking;
end;
$$;

-- Callers hold the parent event row lock. Offers use the same pending inventory
-- as checkout and keep their original deadline when the customer accepts.
create function private.allocate_waitlist(p_session uuid, p_stamp timestamptz) returns void
language plpgsql set search_path = '' as $$
declare
  s public.event_sessions;
  entry record;
  offer_deadline timestamptz;
  offer_duration interval;
  seats uuid[];
  ga jsonb;
  booking uuid;
begin
  select * into s from public.event_sessions where id = p_session;
  if s.canceled_at is not null or s.starts_at is null or s.starts_at <= p_stamp
    or not exists (select 1 from public.events where id = s.event_id and status = 'published') then
    return;
  end if;
  select make_interval(mins => offer_minutes) into offer_duration from private.post_purchase_settings;
  for entry in
    select w.*, c.inventory_kind from private.waitlist_entries w
    join public.event_ticket_categories c on c.id = w.category_id
    where w.session_id = p_session and w.state = 'queued' and c.price_minor is not null
    order by w.created_at, w.id
  loop
    seats := '{}'::uuid[];
    ga := '[]'::jsonb;
    if entry.inventory_kind = 'numbered' then
      seats := private.free_seats(s.id, entry.category_id, p_stamp, entry.quantity);
      if cardinality(seats) < entry.quantity then continue; end if;
    else
      if private.ga_remaining(s.id, entry.category_id, p_stamp) < entry.quantity then continue; end if;
      ga := jsonb_build_array(jsonb_build_object('category_id', entry.category_id, 'quantity', entry.quantity));
    end if;
    offer_deadline := least(s.starts_at, p_stamp + offer_duration);
    booking := private.insert_hold(entry.customer_id, s.event_id, s.id, gen_random_uuid(),
      jsonb_build_object('waitlist_id', entry.id), seats, ga, offer_deadline);
    update private.waitlist_entries set state = 'offered', booking_id = booking, deadline = offer_deadline
    where id = entry.id;
    perform private.enqueue_notice(entry.customer_id, s.event_id, s.id, booking::text, 'offer',
      null, entry.id, s.operational_revision, 'Waitlist offer available',
      'Your requested tickets are held. Open your waitlist to see the deadline and respond.');
  end loop;
end;
$$;

create function private.expire_session_at(p_session uuid, stamp timestamptz)
returns void language plpgsql set search_path = '' as $$
begin
  update public.bookings set state = 'expired'
  where session_id = p_session and state = 'pending' and expires_at <= stamp;
  update private.waitlist_entries w set state = 'expired'
  where w.session_id = p_session and w.state = 'offered' and w.deadline <= stamp;
  update private.waitlist_entries w set state = 'closed'
  from public.event_sessions s
  where w.session_id = p_session and s.id = p_session and s.starts_at <= stamp and w.state = 'queued';
  perform private.expire_payment_attempts(p_session, stamp);
  perform private.allocate_waitlist(p_session, stamp);
end;
$$;

create or replace function private.expire_session(p_session uuid)
returns void language sql set search_path = '' as $$
  select private.expire_session_at(p_session, clock_timestamp())
$$;

create or replace function private.checkout_open(b public.bookings, stamp timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select b.state = 'pending' and b.expires_at > stamp and exists (
    select 1 from public.events e join public.event_sessions s on s.event_id = e.id
    where e.id = b.event_id and s.id = b.session_id and e.status = 'published' and s.starts_at > stamp
      and s.canceled_at is null
  ) and not exists (
    select 1 from private.waitlist_entries w where w.booking_id = b.id and w.state <> 'accepted'
  )
$$;

alter function private.booking_json(uuid) rename to booking_json_baseline;
create function private.booking_json(p_id uuid) returns jsonb
language sql set search_path = '' as $$
  select private.booking_json_baseline(p_id) || jsonb_build_object(
    'refund_policy', case when b.state = 'confirmed' then b.accepted_refund_policy else coalesce(
      (select a.accepted_refund_policy from public.payment_attempts a where a.booking_id = b.id and a.state = 'pending'),
      private.current_refund_policy(b.event_id)
    ) end,
    'session_canceled', s.canceled_at is not null
  )
  from public.bookings b join public.event_sessions s on s.id = b.session_id where b.id = p_id
$$;

create or replace function private.reservation(p_id uuid, p_release boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bookings := private.lock_checkout(p_id);
begin
  if p_release and b.state = 'pending' then
    if exists (select 1 from private.waitlist_entries where booking_id = p_id and state = 'offered') then
      raise exception 'Respond to this offer from your waitlist.' using errcode = 'PT409';
    end if;
    update public.bookings set state = 'canceled' where id = p_id;
    perform private.expire_session(b.session_id);
  end if;
  return private.booking_json(p_id);
end;
$$;

create or replace function private.session_availability(p_session uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.events; s public.event_sessions; stamp timestamptz;
begin
 select * into s from public.event_sessions where id=p_session;
 if not found then raise exception 'Session unavailable' using errcode='P0002'; end if;
 select * into e from public.events where id=s.event_id for update;
 if e.status<>'published' then raise exception 'Event unavailable' using errcode='P0002'; end if;
 select * into s from public.event_sessions where id=p_session;
 stamp:=clock_timestamp();
 perform private.expire_session_at(s.id,stamp);
 return jsonb_build_object('session_id',s.id,'server_now',stamp,'eligible',coalesce(s.canceled_at is null and s.starts_at>stamp,false),'canceled',s.canceled_at is not null,
 'preview','concert-hall-v1',
 'seats',coalesce((select jsonb_agg(jsonb_build_object('id',st.id,'category_id',st.category_id,'section',st.section,'row_label',st.row_label,'row_index',st.row_index,'seat_number',st.seat_number,'columns',st.columns,'label',st.label,
 'available',s.canceled_at is null and not exists(select 1 from public.booking_items i join public.bookings b on b.id=i.booking_id where i.seat_id=st.id and b.session_id=s.id and private.item_allocation(i,b,stamp)>0)) order by st.row_index,st.seat_number) from public.event_seats st where st.event_id=e.id),'[]'::jsonb),
 'categories',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'price_minor',t.price_minor,'kind',t.inventory_kind,'remaining',case when t.inventory_kind='general_admission' then case when s.canceled_at is null then private.ga_remaining(s.id,t.id,stamp) else 0 end else null end) order by t.id) from public.event_ticket_categories t where t.event_id=e.id),'[]'::jsonb));
end; $$;

create or replace function private.create_reservation(p_session uuid,p_key uuid,p_seats uuid[],p_ga jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.events; s public.event_sessions; b public.bookings; canonical jsonb; ids uuid[]; item record; requested integer; used bigint; booking uuid; stamp timestamptz;
begin
 if auth.uid() is null or not public.has_role('customer') then raise exception 'Customer required' using errcode='42501'; end if;
 if p_session is null or p_key is null or p_seats is null or p_ga is null or jsonb_typeof(p_ga)<>'array' then raise exception 'Invalid request' using errcode='22023'; end if;
 if cardinality(p_seats)>20 or jsonb_array_length(p_ga)>20 then raise exception 'Maximum 20 items' using errcode='22023'; end if;
 select coalesce(array_agg(x order by x),'{}'::uuid[]) into ids from unnest(p_seats) x;
 if cardinality(ids)<>(select count(distinct x) from unnest(ids) x) or array_position(ids,null) is not null then raise exception 'Duplicate or invalid seat' using errcode='22023'; end if;
 if exists(select 1 from jsonb_array_elements(p_ga) x where jsonb_typeof(x)<>'object' or (x->>'quantity') is null or (x->>'quantity') !~ '^[0-9]+$' or (x->>'quantity')::numeric not between 1 and 20 or (x->>'category_id') is null) then raise exception 'Invalid quantities' using errcode='22023'; end if;
 if (select count(distinct (x->>'category_id')::uuid) from jsonb_array_elements(p_ga) x)<>jsonb_array_length(p_ga) then raise exception 'Duplicate category' using errcode='22023'; end if;
 if cardinality(ids)+coalesce((select sum((x->>'quantity')::integer) from jsonb_array_elements(p_ga) x),0) not between 1 and 20 then raise exception 'Choose 1 to 20 tickets' using errcode='22023'; end if;
 select jsonb_build_object('session_id',p_session,'seats',to_jsonb(ids),'ga',coalesce((select jsonb_agg(jsonb_build_object('category_id',(x->>'category_id')::uuid,'quantity',(x->>'quantity')::integer) order by (x->>'category_id')::uuid) from jsonb_array_elements(p_ga) x),'[]'::jsonb)) into canonical;
 -- Per-customer retry lock precedes the event lock, including cross-session retries.
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||p_key::text,0));
 select * into b from public.bookings where customer_id=auth.uid() and idempotency_key=p_key;
 if found then
  if b.request<>canonical then raise exception 'Retry key reused with different selection' using errcode='PT409'; end if;
  perform 1 from public.events where id=b.event_id for update;
  perform private.expire_session(b.session_id);
  return private.booking_json(b.id);
 end if;
 select * into s from public.event_sessions where id=p_session;
 if not found then raise exception 'Session unavailable' using errcode='P0002'; end if;
 select * into e from public.events where id=s.event_id for update;
 -- Re-read after taking the lock: a host may have edited the schedule while waiting.
 select * into s from public.event_sessions where id=p_session;
 stamp:=clock_timestamp();
 if e.status<>'published' or s.canceled_at is not null or s.starts_at is null or s.starts_at<=stamp then raise exception 'Session is not accepting reservations' using errcode='PT409'; end if;
 perform private.expire_session_at(s.id,stamp);
 if (select count(*) from public.event_seats st join public.event_ticket_categories t on t.id=st.category_id where st.id=any(ids) and st.event_id=e.id and t.inventory_kind='numbered' and t.price_minor is not null)<>cardinality(ids) then raise exception 'Invalid seat selection' using errcode='22023'; end if;
 if exists(select 1 from public.booking_items i join public.bookings booked on booked.id=i.booking_id where i.seat_id=any(ids) and booked.session_id=s.id and private.item_allocation(i,booked,stamp)>0) then raise exception 'A selected seat is unavailable' using errcode='PT409'; end if;
 for item in select * from jsonb_array_elements(p_ga) loop
  requested:=(item.value->>'quantity')::integer;
  if not exists(select 1 from public.event_ticket_categories t where t.id=(item.value->>'category_id')::uuid and t.event_id=e.id and t.inventory_kind='general_admission' and t.capacity is not null and t.price_minor is not null) then raise exception 'Invalid admission category' using errcode='22023'; end if;
  used:=private.ga_remaining(s.id,(item.value->>'category_id')::uuid,stamp);
  if used<requested then raise exception 'Not enough tickets remain' using errcode='PT409'; end if;
 end loop;
 booking:=private.insert_hold(auth.uid(),e.id,s.id,p_key,canonical,ids,p_ga,stamp+private.hold_duration());
 return private.booking_json(booking);
end; $$;

create or replace function private.guard_inventory_edit() returns trigger language plpgsql set search_path='' as $$
begin
 perform 1 from public.events where id=old.event_id for update;
 if tg_table_name='event_ticket_categories' then
  if new.event_id<>old.event_id or new.inventory_kind<>old.inventory_kind then
   if exists(select 1 from public.booking_items where category_id=old.id) then raise exception 'Category has reservations' using errcode='PT409'; end if;
  end if;
  if new.capacity is distinct from old.capacity then
   if (select count(*) from public.event_seats where category_id=old.id)>coalesce(new.capacity,0) or exists(
    select 1 from public.booking_items i join public.bookings b on b.id=i.booking_id where i.category_id=old.id group by b.session_id having sum(private.item_allocation(i,b,clock_timestamp()))>coalesce(new.capacity,0)
   ) then raise exception 'Capacity is below allocated inventory' using errcode='PT409'; end if;
  end if;
 else
  if (new.canceled_at, new.operational_revision) is distinct from (old.canceled_at, old.operational_revision)
    or (new.starts_at, new.ends_at, new.event_id) is distinct from (old.starts_at, old.ends_at, old.event_id) and (
      old.canceled_at is not null or exists (
        select 1 from public.bookings b where b.session_id = old.id
          and private.allocated(b.state, b.expires_at, clock_timestamp())
      )
    ) then
    if not exists (
      select 1 from private.session_changes c join private.session_operations op on op.id = c.operation_id
      where c.session_id = old.id and c.revision = old.operational_revision + 1
        and new.operational_revision = c.revision and new.event_id = old.event_id
        and (c.old_start, c.old_end) is not distinct from (old.starts_at, old.ends_at)
        and ((op.action = 'reschedule' and new.canceled_at is null
              and (c.new_start, c.new_end) is not distinct from (new.starts_at, new.ends_at))
          or (op.action = 'cancel' and new.canceled_at = op.created_at
              and (new.starts_at, new.ends_at) is not distinct from (old.starts_at, old.ends_at)))
    ) then
      raise exception 'Use session operations to change an allocated or canceled session.' using errcode = 'PT409';
    end if;
  end if;
 end if;
 return new;
end; $$;

create or replace function private.begin_demo_payment(p_id uuid, p_key uuid, p_quote_version integer, p_policy uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.lock_checkout(p_id);
  a public.payment_attempts;
  c public.promo_campaigns;
  stamp timestamptz := clock_timestamp();
  starts timestamptz;
  policy jsonb;
begin
  if p_key is null or p_quote_version is null then
    raise exception 'Payment retry key and quote version required.' using errcode = '22023';
  end if;
  select * into a from public.payment_attempts where booking_id = p_id and idempotency_key = p_key;
  if found then
    if a.quote_version <> p_quote_version or a.accepted_refund_policy->>'id' is distinct from p_policy::text then
      raise exception 'This retry key belongs to an earlier quote.' using errcode = 'PT409';
    end if;
    return private.attempt_json(a);
  end if;
  policy := private.current_refund_policy(b.event_id);
  if policy->>'id' is distinct from p_policy::text then
    raise exception 'Review and accept the current refund policy before paying.' using errcode = 'PT409';
  end if;
  if not private.checkout_open(b, stamp) then
    raise exception 'This reservation can no longer be paid.' using errcode = 'PT409';
  end if;
  if b.quote_version <> p_quote_version then
    raise exception 'The checkout price changed. Review the current total.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.payment_attempts where booking_id = p_id and state = 'pending') then
    raise exception 'A payment attempt is already waiting for a result.' using errcode = 'PT409';
  end if;
  if b.applied_promo_id is not null then
    select * into c from public.promo_campaigns where id = b.applied_promo_id;
    if c.version is distinct from b.applied_promo_version then
      raise exception 'The campaign changed. Apply the code again or remove it to continue.' using errcode = 'PT409';
    end if;
    if private.promo_discount(b, c, stamp) <> b.discount_minor then
      raise exception 'Review the promo discount before paying.' using errcode = 'PT409';
    end if;
  end if;
  select starts_at into starts from public.event_sessions where id = b.session_id;
  insert into public.payment_attempts (
    booking_id, idempotency_key, quote_version, currency, subtotal_minor, discount_minor, promo_code, expires_at, accepted_refund_policy
  ) values (
    p_id, p_key, p_quote_version, b.currency, b.total_minor, b.discount_minor, b.applied_promo_code, least(b.expires_at, starts), policy || jsonb_build_object('accepted_at', stamp)
  ) returning * into a;
  if c.id is not null then
    insert into public.promo_redemptions(attempt_id, campaign_id, customer_id)
    values (a.id, c.id, b.customer_id);
  end if;
  return private.attempt_json(a);
end;
$$;

-- Require the displayed policy version for every new payment attempt.
drop function public.begin_demo_payment(uuid, uuid, integer);
drop function private.begin_demo_payment(uuid, uuid, integer);
create function public.begin_demo_payment(p_id uuid, p_key uuid, p_quote_version integer, p_policy uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.begin_demo_payment(p_id, p_key, p_quote_version, p_policy)
$$;

create function private.waitlist_document(w private.waitlist_entries) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', w.id, 'session_id', w.session_id, 'category_id', w.category_id, 'quantity', w.quantity,
    'state', case when w.state = 'offered' and w.deadline <= clock_timestamp() then 'expired' else w.state end,
    'deadline', w.deadline, 'booking_id', case when w.state = 'accepted' then w.booking_id end,
    'event_title', e.title, 'event_slug', e.slug, 'category_name', c.name, 'starts_at', s.starts_at
  )
  from public.events e, public.event_ticket_categories c, public.event_sessions s
  where e.id = w.event_id and c.id = w.category_id and s.id = w.session_id
$$;

create function private.list_waitlist(p_page integer, p_entry uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_customer();
  return coalesce((
    select jsonb_agg(private.waitlist_document(w) order by w.created_at desc, w.id)
    from (select * from private.waitlist_entries where customer_id = auth.uid() and (p_entry is null or id = p_entry)
      order by created_at desc, id limit 26 offset (greatest(1, least(p_page, 1000)) - 1) * 25) w
  ), '[]'::jsonb);
end;
$$;

create function private.join_waitlist(p_session uuid, p_category uuid, p_quantity integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.event_sessions;
  c public.event_ticket_categories;
  w private.waitlist_entries;
  stamp timestamptz;
  available integer;
begin
  perform private.require_customer();
  if p_quantity is null or p_quantity not between 1 and 20 then
    raise exception 'Choose 1 to 20 admissions.' using errcode = '22023';
  end if;
  s := private.lock_session(p_session);
  stamp := clock_timestamp();
  if s.canceled_at is not null or s.starts_at is null or s.starts_at <= stamp
    or not exists (select 1 from public.events where id = s.event_id and status = 'published') then
    raise exception 'This session is unavailable.' using errcode = 'PT409';
  end if;
  select * into c from public.event_ticket_categories where id = p_category and event_id = s.event_id and price_minor is not null;
  if not found then raise exception 'Category unavailable.' using errcode = 'P0002'; end if;
  perform private.expire_session_at(s.id, stamp);
  select * into w from private.waitlist_entries
  where customer_id = auth.uid() and session_id = s.id and category_id = c.id and state in ('queued', 'offered');
  if found then
    if w.quantity <> p_quantity then raise exception 'Leave your active entry before changing quantity.' using errcode = 'PT409'; end if;
    return private.waitlist_document(w);
  end if;
  if c.inventory_kind = 'numbered' then
    available := cardinality(private.free_seats(s.id, c.id, stamp, p_quantity));
  else
    available := private.ga_remaining(s.id, c.id, stamp);
  end if;
  if available >= p_quantity then raise exception 'These tickets are available now. Book them from the event page.' using errcode = 'PT409'; end if;
  if p_quantity > coalesce(c.capacity, 0) or (c.inventory_kind = 'numbered'
    and p_quantity > (select count(*) from public.event_seats where category_id = c.id)) then
    raise exception 'This quantity exceeds the category capacity.' using errcode = 'PT409';
  end if;
  insert into private.waitlist_entries(customer_id, event_id, session_id, category_id, quantity)
  values (auth.uid(), s.event_id, s.id, c.id, p_quantity) returning * into w;
  return private.waitlist_document(w);
end;
$$;

create function private.respond_to_waitlist(p_entry uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  w private.waitlist_entries;
  s public.event_sessions;
begin
  perform private.require_customer();
  select * into w from private.waitlist_entries where id = p_entry and customer_id = auth.uid();
  if not found then raise exception 'Waitlist entry unavailable.' using errcode = 'P0002'; end if;
  if p_action is null or p_action not in ('accept', 'leave') then
    raise exception 'Invalid waitlist action.' using errcode = '22023';
  end if;
  s := private.lock_session(w.session_id);
  perform private.expire_session(s.id);
  select * into w from private.waitlist_entries where id = p_entry;
  if p_action = 'accept' and w.state = 'offered' then
    if w.deadline <= clock_timestamp() then
      perform private.expire_session(s.id);
      select * into w from private.waitlist_entries where id = p_entry;
    elsif s.canceled_at is null and s.starts_at > clock_timestamp()
      and exists (select 1 from public.events where id = s.event_id and status = 'published') then
      update private.waitlist_entries set state = 'accepted' where id = p_entry returning * into w;
    end if;
  elsif p_action = 'leave' and w.state in ('queued', 'offered') then
    update private.waitlist_entries set state = 'declined' where id = p_entry returning * into w;
    update public.bookings set state = 'canceled' where id = w.booking_id and state = 'pending';
    perform private.expire_session(s.id);
  end if;
  return private.waitlist_document(w);
end;
$$;

create function private.booking_schedule(p_booking uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'revision', c.revision, 'action', op.action, 'reason', op.reason,
    'old_start', c.old_start, 'old_end', c.old_end, 'new_start', c.new_start, 'new_end', c.new_end,
    'decision', d.state, 'decided_at', d.decided_at, 'changed_at', op.created_at
  )
  from public.bookings b join private.session_changes c on c.session_id = b.session_id
  join private.session_operations op on op.id = c.operation_id
  left join private.schedule_decisions d on d.change_id = c.id and d.booking_id = b.id
  where b.id = p_booking and (d.change_id is not null or op.action = 'cancel')
  order by (op.action = 'cancel') desc, (coalesce(d.state, '') = 'declined') desc, c.revision desc
  limit 1
$$;

create function private.refund_document(r private.refunds) returns jsonb
language sql stable set search_path = '' as $$
  select (to_jsonb(r) - 'request_key') || jsonb_build_object(
    'items', (select jsonb_agg(to_jsonb(i) - 'refund_id' order by i.ticket_id) from private.refund_items i where i.refund_id = r.id),
    'history', (select jsonb_agg(to_jsonb(h) - 'refund_id' order by h.id) from private.refund_history h where h.refund_id = r.id)
  )
$$;

-- Net payment is allocated over the original admission weights. Differences
-- between consecutive cumulative floors distribute the full integer total.
create function private.refund_options(b public.bookings, p_now timestamptz) returns jsonb
language plpgsql set search_path = '' as $$
declare
  s public.event_sessions;
  payment public.payment_attempts;
  change jsonb;
  terms jsonb;
  legacy text;
  legacy_note text;
  mode text := 'voluntary';
  blocked text;
  percent integer;
  options jsonb;
begin
  select * into s from public.event_sessions where id = b.session_id;
  select * into payment from public.payment_attempts where booking_id = b.id and state = 'succeeded';
  select r.state, r.terms, r.note into legacy, terms, legacy_note
  from private.legacy_refund_reviews r where r.booking_id = b.id;
  terms := coalesce(b.accepted_refund_policy, terms);
  change := private.booking_schedule(b.id);

  if s.canceled_at is not null then mode := 'organizer_cancel';
  elsif change->>'decision' in ('pending', 'declined') then mode := 'declined_reschedule';
  end if;
  if mode <> 'voluntary' then
    terms := jsonb_build_object('refund_percent', 100, 'schedule_change_id', change->>'id', 'reason', mode);
  end if;
  percent := coalesce((terms->>'refund_percent')::integer, 0);

  blocked := case
    when payment.id is null then 'No successful payment is recorded.'
    when mode = 'voluntary' and terms is null then case legacy
      when 'pending' then 'A policy review is pending.'
      when 'rejected' then 'The policy review could not establish eligible terms.'
      else 'This purchase needs a legacy policy review.'
    end
    when mode = 'voluntary' and (s.starts_at is null or p_now >= s.starts_at
      or s.starts_at - p_now < make_interval(hours => (terms->>'cutoff_hours')::integer))
      then 'The refund cutoff in the purchase policy has passed.'
    when mode = 'declined_reschedule' and change->>'decision' = 'pending' and exists (
      select 1 from private.refunds r where r.booking_id = b.id and r.state in ('processing', 'uncertain')
    ) then 'Resolve the outstanding refund before deciding on the revised schedule.'
  end;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'label', a.label,
    'paid_minor', a.net_minor, 'refund_minor', case when a.denied is null then a.net_minor * percent / 100 else 0 end,
    'eligible', a.denied is null, 'reason', a.denied
  ) order by a.item_id, a.admission_number), '[]'::jsonb) into options
  from (
    select amounts.*, case
      when amounts.checked then 'Already checked in.'
      when amounts.status = 'canceled' then 'This ticket was canceled.'
      when amounts.status = 'refund_pending' then 'A refund is already in progress.'
      else blocked
    end as denied
    from (
      select weighted.*,
        case when payment.subtotal_minor > 0 then
          div(payment.amount_minor::numeric * weighted.running, payment.subtotal_minor)
          - div(payment.amount_minor::numeric * (weighted.running - weighted.unit_price_minor), payment.subtotal_minor)
          else 0 end::bigint as net_minor
      from (
        select t.id, i.id as item_id, t.admission_number, t.status, ci.ticket_id is not null as checked,
          case when i.seat_id is not null then i.label else i.label || ' · Admission ' || t.admission_number end as label,
          i.unit_price_minor, sum(i.unit_price_minor) over (order by i.id, t.admission_number rows unbounded preceding) as running
        from public.booking_items i join public.tickets t on t.item_id = i.id
        left join public.ticket_check_ins ci on ci.ticket_id = t.id
        where i.booking_id = b.id
      ) weighted
    ) amounts
  ) a;
  return jsonb_build_object(
    'mode', mode, 'terms', terms, 'schedule', change, 'options', options,
    'legacy_state', legacy, 'legacy_note', legacy_note, 'legacy_needed', b.accepted_refund_policy is null,
    'effective_start', s.starts_at, 'original_start', b.confirmed_starts_at
  );
end;
$$;

create function private.booking_care(p_booking uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.owns_checkout(p_booking);
begin
  return private.refund_options(b, clock_timestamp()) || jsonb_build_object('refunds', coalesce((
    select jsonb_agg(private.refund_document(r) order by r.created_at desc, r.id) from private.refunds r where r.booking_id = b.id
  ), '[]'::jsonb));
end;
$$;

create function private.request_legacy_review(p_booking uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.bookings := private.lock_checkout(p_booking);
begin
  if b.state <> 'confirmed' or b.accepted_refund_policy is not null then
    raise exception 'This booking does not need legacy review.' using errcode = 'PT409';
  end if;
  insert into private.legacy_refund_reviews(booking_id, requested_by)
  values (b.id, auth.uid()) on conflict (booking_id) do nothing;
  return private.booking_care(p_booking);
end;
$$;

create function private.review_legacy_refund(
  p_booking uuid, p_action text, p_cutoff integer, p_percent integer, p_note text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare r private.legacy_refund_reviews;
begin
  perform private.require_admin();
  if p_action is null or p_action not in ('approved', 'rejected')
    or p_note is null or length(btrim(p_note)) not between 1 and 1000
    or (p_action = 'approved' and (p_cutoff is null or p_cutoff not between 0 and 8760
      or p_percent is null or p_percent not between 0 and 100)) then
    raise exception 'Enter a decision, applicable terms and a review note.' using errcode = '22023';
  end if;
  perform 1 from public.events e join public.bookings b on b.event_id = e.id where b.id = p_booking for update of e;
  update private.legacy_refund_reviews set state = p_action, note = btrim(p_note),
    decided_by = auth.uid(), decided_at = clock_timestamp(),
    terms = case when p_action = 'approved' then jsonb_build_object(
      'cutoff_hours', p_cutoff, 'refund_percent', p_percent, 'legacy_review', true, 'review_note', btrim(p_note)
    ) end
  where booking_id = p_booking and state = 'pending' returning * into r;
  if not found then raise exception 'This review has already closed or is unavailable.' using errcode = 'PT409'; end if;
  perform private.enqueue_notice(b.customer_id, b.event_id, b.session_id, 'legacy:' || b.id, 'refund',
    b.id, null, null, 'Refund policy review completed', 'Open your booking to see the decision and applicable terms.')
  from public.bookings b where b.id = p_booking;
  return to_jsonb(r);
end;
$$;


create function private.record_refund_state(
  r private.refunds, p_state text, p_source text, p_actor uuid, p_reference uuid, p_detail text
) returns private.refunds language plpgsql set search_path = '' as $$
declare
  updated private.refunds;
  b public.bookings;
begin
  update private.refunds set state = p_state, updated_at = clock_timestamp() where id = r.id returning * into updated;
  insert into private.refund_history(refund_id, actor_id, source, state, provider_reference, detail)
  values (r.id, p_actor, p_source, p_state, p_reference, p_detail);
  if p_state in ('succeeded', 'failed') then
    update public.tickets t set status = case when p_state = 'succeeded' then 'canceled' else 'valid' end
    where t.status = 'refund_pending' and exists (
      select 1 from private.refund_items i where i.refund_id = r.id and i.ticket_id = t.id
    );
  end if;
  select * into b from public.bookings where id = r.booking_id;
  if p_state = 'succeeded' then perform private.expire_session(b.session_id); end if;
  perform private.enqueue_notice(b.customer_id, b.event_id, b.session_id, r.id::text || ':' || p_state,
    'refund', b.id, null, null, 'Refund ' || p_state,
    case p_state
      when 'processing' then 'Your selected admissions are held while your cancellation is processed.'
      when 'succeeded' then 'Your selected admissions were canceled. See booking details for the refund amount.'
      when 'uncertain' then 'Your admissions are on hold while the provider result is reviewed.'
      else 'The provider reported a failure. See your booking for the current ticket status.'
    end);
  return updated;
end;
$$;

create function private.request_refund(
  p_booking uuid, p_key uuid, p_tickets uuid[], p_mode text, p_amount bigint, p_change uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.lock_checkout(p_booking);
  r private.refunds;
  quote jsonb;
  selected uuid[];
  existing uuid[];
  eligible uuid[];
  total bigint;
  payment uuid;
begin
  select array_agg(t order by t) into selected from unnest(p_tickets) t;
  if p_key is null or p_mode is null or p_amount is null or p_amount < 0
    or cardinality(selected) is null or cardinality(selected) not between 1 and 20
    or array_position(selected, null) is not null
    or cardinality(selected) <> (select count(distinct t) from unnest(selected) t) then
    raise exception 'Select distinct tickets and confirm the refund amount.' using errcode = '22023';
  end if;
  select * into r from private.refunds where booking_id = p_booking and request_key = p_key;
  if found then
    select array_agg(ticket_id order by ticket_id) into existing from private.refund_items where refund_id = r.id;
    if (existing, r.reason, r.amount_minor, r.terms->>'confirmed_change_id')
      is distinct from (selected, p_mode, p_amount, p_change::text) then
      raise exception 'Retry key reused for a different refund.' using errcode = 'PT409';
    end if;
    return private.refund_document(r);
  end if;
  quote := private.refund_options(b, clock_timestamp());
  if quote->>'mode' is distinct from p_mode or quote->'schedule'->>'id' is distinct from p_change::text then
    raise exception 'Your refund options have changed. Refresh the booking.' using errcode = 'PT409';
  end if;
  select array_agg((o->>'id')::uuid order by (o->>'id')::uuid) into eligible
  from jsonb_array_elements(quote->'options') o where (o->>'eligible')::boolean;
  if eligible is null or not selected <@ eligible then
    raise exception 'One or more selected admissions are no longer eligible. Refresh the booking.' using errcode = 'PT409';
  end if;
  if p_mode = 'declined_reschedule' and quote->'schedule'->>'decision' = 'pending' then
    if selected <> eligible then
      raise exception 'Declining the change applies to all remaining unused admissions.' using errcode = 'PT409';
    end if;
    update private.schedule_decisions set state = 'declined', actor_id = auth.uid(), decided_at = clock_timestamp()
    where change_id = p_change and booking_id = p_booking and state = 'pending';
  end if;

  select sum((o->>'refund_minor')::bigint) into total from jsonb_array_elements(quote->'options') o
  where (o->>'id')::uuid = any(selected);
  if total <> p_amount then raise exception 'Refund amount changed. Review the new amount.' using errcode = 'PT409'; end if;
  select id into payment from public.payment_attempts where booking_id = p_booking and state = 'succeeded';
  insert into private.refunds(booking_id, payment_id, request_key, actor_id, reason, provider, amount_minor, terms)
  values (p_booking, payment, p_key, auth.uid(), p_mode, case when total = 0 then 'none' else 'demo' end,
    total, (quote->'terms') || jsonb_build_object('confirmed_change_id', p_change))
  returning * into r;
  insert into private.refund_items(refund_id, ticket_id, amount_minor)
  select r.id, (o->>'id')::uuid, (o->>'refund_minor')::bigint
  from jsonb_array_elements(quote->'options') o where (o->>'id')::uuid = any(selected);
  update public.tickets set status = 'refund_pending' where id = any(selected);
  r := private.record_refund_state(r, 'processing', 'customer', auth.uid(), null, null);
  if total = 0 then r := private.record_refund_state(r, 'succeeded', 'system', null, null, 'No provider payment was required.'); end if;
  return private.refund_document(r);
end;
$$;

create function private.playable_refund(p_booking uuid, p_refund uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.owns_checkout(p_booking);
  r private.refunds;
begin
  select * into r from private.refunds where id = p_refund and booking_id = b.id and provider = 'demo';
  if not found then raise exception 'Demo refund unavailable.' using errcode = 'P0002'; end if;
  return private.refund_document(r);
end;
$$;

create function private.record_refund_callback(
  p_reference uuid, p_refund uuid, p_amount bigint, p_currency text, p_outcome text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r private.refunds;
  receipt private.refund_history;
begin
  if p_reference is null or p_refund is null or p_amount is null or p_amount <= 0
    or p_outcome is null or p_outcome not in ('succeeded', 'failed', 'uncertain') or p_currency is distinct from 'BDT' then
    raise exception 'Invalid demo refund result.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('demo-refund:' || p_reference::text, 0));
  perform 1 from public.events e join public.bookings b on b.event_id = e.id
    join private.refunds target on target.booking_id = b.id where target.id = p_refund for update of e;
  select * into r from private.refunds where id = p_refund and provider = 'demo';
  if not found then raise exception 'Demo refund unavailable.' using errcode = 'P0002'; end if;
  if p_amount <> r.amount_minor then raise exception 'The reported refund amount differs.' using errcode = 'PT409'; end if;
  select * into receipt from private.refund_history where provider_reference = p_reference;
  if found then
    if receipt.refund_id <> p_refund or receipt.state <> p_outcome then
      raise exception 'The provider reference is already in use.' using errcode = 'PT409';
    end if;
    return private.refund_document(r);
  end if;
  if r.state in ('succeeded', 'failed') then
    raise exception 'This refund already has a final outcome.' using errcode = 'PT409';
  end if;
  r := private.record_refund_state(r, p_outcome, 'provider', null, p_reference, null);
  return private.refund_document(r);
end;
$$;

create function private.resolve_refund(p_refund uuid, p_outcome text, p_note text, p_reference uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r private.refunds;
begin
  perform private.require_admin();
  if p_outcome is null or p_outcome not in ('succeeded', 'failed') or p_reference is null
    or p_note is null or length(btrim(p_note)) not between 1 and 1000 then
    raise exception 'Enter a verified final provider outcome, reference and note.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('demo-refund:' || p_reference::text, 0));
  perform 1 from public.events e join public.bookings b on b.event_id = e.id
    join private.refunds target on target.booking_id = b.id where target.id = p_refund for update of e;
  select * into r from private.refunds where id = p_refund and state in ('uncertain', 'processing');
  if not found or exists (select 1 from private.refund_history where provider_reference = p_reference) then
    raise exception 'This refund or provider reference can no longer be reconciled.' using errcode = 'PT409';
  end if;
  r := private.record_refund_state(r, p_outcome, 'admin', auth.uid(), p_reference, btrim(p_note));
  return private.refund_document(r);
end;
$$;

create function private.accept_reschedule(p_booking uuid, p_change uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.lock_checkout(p_booking);
  s public.event_sessions;
  change jsonb := private.booking_schedule(p_booking);
begin
  select * into s from public.event_sessions where id = b.session_id;
  if change->>'id' is distinct from p_change::text or coalesce(change->>'decision', '') not in ('pending', 'accepted')
    or s.canceled_at is not null then
    raise exception 'This schedule choice is no longer available.' using errcode = 'PT409';
  end if;
  if change->>'decision' = 'pending' then
    if s.starts_at <= clock_timestamp() or not exists (
      select 1 from public.tickets t join public.booking_items i on i.id = t.item_id
      where i.booking_id = b.id and t.status = 'valid'
      and not exists (select 1 from public.ticket_check_ins ci where ci.ticket_id = t.id)
    ) then raise exception 'There are no unused admissions for this revised session.' using errcode = 'PT409'; end if;
    update private.schedule_decisions set state = 'accepted', actor_id = auth.uid(), decided_at = clock_timestamp()
    where booking_id = p_booking and change_id = p_change and state = 'pending';
    perform private.enqueue_reminder(b, s);
  end if;
  return private.booking_care(p_booking);
end;
$$;

create function private.owned_operational_event(p_event uuid) returns public.events
language plpgsql set search_path = '' as $$
declare e public.events;
begin
  if auth.uid() is null or not private.approved_host() then
    raise exception 'Approved host access required.' using errcode = '42501';
  end if;
  select * into e from public.events where id = p_event and host_id = auth.uid();
  if not found then raise exception 'Event unavailable.' using errcode = 'P0002'; end if;
  return e;
end;
$$;

create function private.event_operations(p_event uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.events := private.owned_operational_event(p_event);
begin
  return jsonb_build_object(
    'title', e.title, 'policy', private.current_refund_policy(e.id), 'server_now', clock_timestamp(),
    'sessions', coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
      'revision', s.operational_revision, 'canceled_at', s.canceled_at,
      'unused', (select count(*) from public.tickets t join public.booking_items i on i.id = t.item_id
         join public.bookings b on b.id = i.booking_id where b.session_id = s.id and t.status <> 'canceled'
         and not exists (select 1 from public.ticket_check_ins ci where ci.ticket_id = t.id))
    ) order by s.starts_at, s.id) from public.event_sessions s where s.event_id = e.id and s.starts_at is not null), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(to_jsonb(h) order by h.created_at desc, h.id) from (
      select c.id, c.session_id, c.revision, c.old_start, c.old_end, c.new_start, c.new_end,
        op.action, op.reason, op.actor_id, op.created_at
      from private.session_changes c join private.session_operations op on op.id = c.operation_id
      where op.event_id = e.id order by op.created_at desc, c.id limit 100
    ) h), '[]'::jsonb)
  );
end;
$$;

create function private.save_refund_policy(p_event uuid, p_expected uuid, p_hours integer, p_percent integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.events := private.owned_operational_event(p_event);
  p private.refund_policies;
begin
  if p_hours is null or p_hours not between 0 and 8760 or p_percent is null or p_percent not between 0 and 100 then
    raise exception 'Enter a valid cutoff and refund percentage.' using errcode = '22023';
  end if;
  perform 1 from public.events where id = e.id for update;
  if private.current_refund_policy(e.id)->>'id' is distinct from p_expected::text then
    raise exception 'The policy has changed. Reload before saving.' using errcode = 'PT409';
  end if;
  insert into private.refund_policies(event_id, version, cutoff_hours, refund_percent, actor_id)
  values (e.id, coalesce((select max(r.version) from private.refund_policies r where r.event_id = e.id), 0) + 1,
    p_hours, p_percent, auth.uid()) returning * into p;
  return private.policy_document(p);
end;
$$;


create function private.change_schedule(
  p_event uuid, p_key uuid, p_session uuid, p_action text, p_reason text, p_new_start timestamptz, p_expected jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.events := private.owned_operational_event(p_event);
  op private.session_operations;
  s public.event_sessions;
  affected uuid[];
  actual jsonb;
  requested jsonb;
  stamp timestamptz;
  delta interval;
  c private.session_changes;
begin
  if p_key is null or p_action is null or p_action not in ('cancel', 'reschedule')
    or p_reason is null or length(btrim(p_reason)) not between 1 and 1000
    or p_expected is null or jsonb_typeof(p_expected) <> 'object'
    or ((p_action = 'reschedule') <> (p_new_start is not null)) then
    raise exception 'Confirm the session scope, action and reason.' using errcode = '22023';
  end if;
  perform 1 from public.events where id = e.id for update;
  stamp := clock_timestamp();
  requested := jsonb_build_object('session', p_session, 'action', p_action,
    'reason', btrim(p_reason), 'starts_at', p_new_start, 'expected', p_expected);
  select * into op from private.session_operations where id = p_key and event_id = e.id;
  if found then
    if op.request <> requested then raise exception 'Operation key reused for a different change.' using errcode = 'PT409'; end if;
    return private.event_operations(p_event);
  end if;
  select array_agg(id order by starts_at, id),
    jsonb_object_agg(id, jsonb_build_object('revision', operational_revision, 'starts_at', starts_at, 'ends_at', ends_at))
  into affected, actual
  from public.event_sessions where event_id = p_event and (p_session is null or id = p_session)
    and canceled_at is null and starts_at is not null
    and (starts_at > stamp or (p_action = 'cancel' and ends_at > stamp));
  if affected is null or p_expected <> actual then
    raise exception 'The selected schedule changed or is no longer available. Reload before continuing.' using errcode = 'PT409';
  end if;
  if p_action = 'reschedule' then
    if p_new_start <= stamp then raise exception 'The revised start must be in the future.' using errcode = '22023'; end if;
    select p_new_start - starts_at into delta from public.event_sessions where id = affected[1];
    if delta = interval '0' then raise exception 'Choose a different start time.' using errcode = '22023'; end if;
  end if;
  insert into private.session_operations(id, event_id, session_id, action, actor_id, reason, request, created_at)
  values (p_key, e.id, p_session, p_action, auth.uid(), btrim(p_reason), requested, stamp)
  on conflict (id) do nothing returning * into op;
  if not found then raise exception 'Operation key already in use.' using errcode = 'PT409'; end if;

  for s in select * from public.event_sessions where id = any(affected) order by id loop
    insert into private.session_changes(operation_id, session_id, revision, old_start, old_end, new_start, new_end)
    values (op.id, s.id, s.operational_revision + 1, s.starts_at, s.ends_at, s.starts_at + delta, s.ends_at + delta)
    returning * into c;
    update public.event_sessions set operational_revision = c.revision,
      canceled_at = case when p_action = 'cancel' then op.created_at end,
      starts_at = coalesce(c.new_start, s.starts_at), ends_at = coalesce(c.new_end, s.ends_at) where id = s.id;

    update public.bookings set state = 'canceled' where session_id = s.id and state = 'pending';
    perform private.expire_payment_attempts(s.id, stamp);
    if p_action = 'cancel' then
      perform private.enqueue_notice(w.customer_id, w.event_id, s.id, c.id::text || ':' || w.id, 'offer_closed',
        null, w.id, c.revision, 'Waitlist closed', op.reason)
      from private.waitlist_entries w where w.session_id = s.id and w.state in ('queued', 'offered', 'accepted')
        and not exists (select 1 from public.bookings b where b.id = w.booking_id and b.state = 'confirmed');
      update private.waitlist_entries w set state = 'closed' where w.session_id = s.id
        and w.state in ('queued', 'offered', 'accepted')
        and not exists (select 1 from public.bookings b where b.id = w.booking_id and b.state = 'confirmed');
    else
      update private.waitlist_entries set state = 'queued', booking_id = null, deadline = null
      where session_id = s.id and state = 'offered';
      perform private.enqueue_notice(w.customer_id, w.event_id, s.id, c.id::text || ':' || w.id, 'reschedule',
        null, w.id, c.revision, 'Waitlisted session rescheduled', op.reason)
      from private.waitlist_entries w where w.session_id = s.id and (
        w.state = 'queued' or (w.state = 'accepted' and exists (
          select 1 from public.bookings b where b.id = w.booking_id and b.state = 'canceled'
        ))
      );
      update private.waitlist_entries w set state = 'closed' where w.session_id = s.id and w.state = 'accepted'
        and exists (select 1 from public.bookings b where b.id = w.booking_id and b.state = 'canceled');
    end if;

    update private.schedule_decisions d set state = 'superseded', decided_at = stamp, actor_id = auth.uid()
    from public.bookings b where d.booking_id = b.id and b.session_id = s.id and d.state = 'pending';
    if p_action = 'reschedule' then
      insert into private.schedule_decisions(change_id, booking_id)
      select c.id, b.id from public.bookings b where b.session_id = s.id and b.state = 'confirmed'
        and not exists (select 1 from private.schedule_decisions d where d.booking_id = b.id and d.state = 'declined')
        and exists (
          select 1 from public.tickets t join public.booking_items i on i.id = t.item_id
          where i.booking_id = b.id and t.status <> 'canceled'
            and not exists (select 1 from public.ticket_check_ins ci where ci.ticket_id = t.id)
        );
      update public.tickets t set code = upper(replace(gen_random_uuid()::text, '-', ''))
      from public.booking_items i join public.bookings b on b.id = i.booking_id
      where t.item_id = i.id and b.session_id = s.id and t.status <> 'canceled';
    end if;

    update private.notification_jobs set state = 'suppressed', completed_at = stamp
    where session_id = s.id and kind = 'reminder' and state = 'queued';
    perform private.enqueue_notice(b.customer_id, b.event_id, s.id, c.id::text || ':' || b.id,
      case when p_action = 'cancel' then 'cancellation' else 'reschedule' end, b.id, null,
      c.revision, case when p_action = 'cancel' then 'Session canceled' else 'Session rescheduled' end, op.reason)
    from public.bookings b where b.session_id = s.id and b.state = 'confirmed';
    if p_action = 'reschedule' then
      perform private.expire_session(s.id);
    end if;
  end loop;
  return private.event_operations(p_event);
end;
$$;

create function private.ticket_usable(b public.bookings, s public.event_sessions, p_status text) returns boolean
language sql stable set search_path = '' as $$
  select p_status = 'valid' and s.canceled_at is null and not exists (
    select 1 from private.schedule_decisions d
    where d.booking_id = b.id and d.state in ('pending', 'declined')
  )
$$;

create or replace function private.ticket_details(p_booking uuid, p_ticket uuid)
returns setof jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'booking_id', b.id, 'event_title', b.confirmed_event_title, 'venue_name', b.confirmed_venue,
    'starts_at', coalesce(s.starts_at, b.confirmed_starts_at), 'session_id', b.session_id, 'label', i.label,
    'category_name', i.category_name, 'is_numbered', i.seat_id is not null,
    'admission_number', t.admission_number, 'code', case when access.usable then t.code else '' end,
    'status', case when t.status = 'canceled' or s.canceled_at is not null then 'canceled'
      when t.status = 'refund_pending' then 'refund_pending'
      when not access.usable then 'schedule_hold' else t.status end,
    'checked_in_at', ci.checked_in_at
  )
  from public.tickets t join public.booking_items i on i.id = t.item_id
  join public.bookings b on b.id = i.booking_id join public.event_sessions s on s.id = b.session_id
  cross join lateral (select private.ticket_usable(b, s, t.status) as usable) access
  left join public.ticket_check_ins ci on ci.ticket_id = t.id
  where b.state = 'confirmed' and b.customer_id = auth.uid()
    and (p_booking is null or b.id = p_booking) and (p_ticket is null or t.id = p_ticket)
  order by i.label, i.id, t.admission_number;
$$;

create or replace function private.check_in_ticket(p_event uuid, p_session uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  credential text := upper(regexp_replace(coalesce(p_code, ''), '[[:space:]-]', '', 'g'));
  ticket record;
  checked timestamptz;
begin
  perform private.managed_event(p_event);
  perform 1 from public.events where id = p_event for update;
  if not exists (select 1 from public.event_sessions where id = p_session and event_id = p_event) then
    raise exception 'Session unavailable.' using errcode = 'P0002';
  end if;
  if credential !~ '^[0-9A-F]{32}$' then return jsonb_build_object('status', 'invalid'); end if;
  select t.id, b.session_id, private.ticket_usable(b, s, t.status) as usable into ticket
  from public.tickets t join public.booking_items i on i.id = t.item_id
  join public.bookings b on b.id = i.booking_id join public.event_sessions s on s.id = b.session_id
  where t.code = credential and b.event_id = p_event and b.state = 'confirmed';
  if not found or not ticket.usable then return jsonb_build_object('status', 'invalid'); end if;
  if ticket.session_id <> p_session then return jsonb_build_object('status', 'wrong_session'); end if;

  insert into public.ticket_check_ins(ticket_id, session_id, operator_id)
  values (ticket.id, p_session, auth.uid()) on conflict (ticket_id) do nothing returning checked_in_at into checked;
  if found then return jsonb_build_object('status', 'accepted', 'checked_in_at', checked); end if;
  select checked_in_at into checked from public.ticket_check_ins where ticket_id = ticket.id;
  return jsonb_build_object('status', 'already_checked_in', 'checked_in_at', checked);
end;
$$;


create function private.run_waitlist_sweep(p_limit integer) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  candidate record;
  handled integer := 0;
  stamp timestamptz := clock_timestamp();
begin
  for candidate in
    select due.session_id, due.event_id
    from (
      select b.session_id, b.event_id, b.expires_at as due_at
      from public.bookings b where b.state = 'pending' and b.expires_at <= stamp
      union all
      select w.session_id, w.event_id, s.starts_at
      from private.waitlist_entries w join public.event_sessions s on s.id = w.session_id
      where w.state = 'queued' and s.starts_at <= stamp
    ) due
    group by due.session_id, due.event_id order by min(due.due_at), due.session_id
    limit greatest(1, least(p_limit, 100))
  loop
    perform 1 from public.events where id = candidate.event_id for update skip locked;
    if not found then continue; end if;
    perform private.expire_session(candidate.session_id);
    handled := handled + 1;
  end loop;
  return handled;
end;
$$;

create function private.notice_is_current(j private.notification_jobs, p_now timestamptz)
returns boolean language plpgsql stable set search_path = '' as $$
begin
  if j.kind = 'offer' then
    return exists (
      select 1 from private.waitlist_entries w join public.event_sessions s on s.id = w.session_id
      join public.events e on e.id = s.event_id
      where w.id = j.waitlist_id and w.state = 'offered' and w.deadline > p_now
        and j.occurrence = w.booking_id::text and s.canceled_at is null and s.starts_at > p_now and e.status = 'published'
    );
  end if;
  if j.kind = 'reminder' then
    return exists (
      select 1 from public.bookings b join public.event_sessions s on s.id = b.session_id
      join public.booking_items i on i.booking_id = b.id join public.tickets t on t.item_id = i.id
      where b.id = j.booking_id and b.state = 'confirmed' and s.operational_revision = j.revision
        and s.starts_at > p_now and private.ticket_usable(b, s, t.status)
        and not exists (select 1 from public.ticket_check_ins ci where ci.ticket_id = t.id)
    );
  end if;
  return true;
end;
$$;

create function private.deliver_notices(p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  candidate record;
  j private.notification_jobs;
  stamp timestamptz;
  error_code text;
  outcome text;
  delivered integer := 0;
  suppressed integer := 0;
  retried integer := 0;
  failed integer := 0;
begin
  for candidate in
    select id, event_id from private.notification_jobs where state = 'queued' and run_at <= clock_timestamp()
    order by run_at, id limit greatest(1, least(p_limit, 100))
  loop
    -- Match the event-first order used by checkout and schedule changes.
    perform 1 from public.events where id = candidate.event_id for update skip locked;
    if not found then continue; end if;
    select * into j from private.notification_jobs where id = candidate.id and state = 'queued' for update skip locked;
    stamp := clock_timestamp();
    if not found or j.run_at > stamp then continue; end if;
    error_code := null;
    if not private.notice_is_current(j, stamp) then
      outcome := 'suppressed';
      suppressed := suppressed + 1;
    else
      begin
        insert into private.notification_inbox(job_id, recipient) values (j.id, j.recipient)
        on conflict (job_id) do nothing;
        outcome := 'delivered';
        delivered := delivered + 1;
      exception when others then
        get stacked diagnostics error_code = returned_sqlstate;
        if j.attempts >= 4 then
          outcome := 'failed';
          failed := failed + 1;
        else
          outcome := 'retry';
          retried := retried + 1;
        end if;
      end;
    end if;
    insert into private.notification_attempts(job_id, attempt, outcome, error_code)
    values (j.id, j.attempts + 1, outcome, error_code);
    update private.notification_jobs set attempts = attempts + 1,
      state = case when outcome = 'retry' then 'queued' else outcome end,
      run_at = case when outcome = 'retry' then stamp + make_interval(secs => 30 * (1 << j.attempts)) else run_at end,
      completed_at = case when outcome <> 'retry' then stamp end
    where id = j.id;
  end loop;
  return jsonb_build_object('delivered', delivered, 'suppressed', suppressed, 'retried', retried, 'failed', failed);
end;
$$;

create function private.notification_inbox(p_page integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in to read your inbox.' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(to_jsonb(recent) order by recent.delivered_at desc, recent.id)
    from (select j.id, j.kind, j.title, j.message, j.booking_id, j.waitlist_id, i.delivered_at, i.read_at
      from private.notification_inbox i join private.notification_jobs j on j.id = i.job_id
      where i.recipient = auth.uid() order by i.delivered_at desc, j.id
      limit 26 offset (greatest(1, least(p_page, 1000)) - 1) * 25) recent
  ), '[]'::jsonb);
end;
$$;

create function private.read_notification(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare stamp timestamptz;
begin
  if auth.uid() is null then raise exception 'Sign in to read your inbox.' using errcode = '42501'; end if;
  update private.notification_inbox set read_at = coalesce(read_at, clock_timestamp())
  where job_id = p_id and recipient = auth.uid() returning read_at into stamp;
  if not found then raise exception 'Notification unavailable.' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', p_id, 'read_at', stamp);
end;
$$;

create function private.post_purchase_review(p_page integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare row_offset integer := (greatest(1, least(p_page, 1000)) - 1) * 25;
begin
  perform private.require_admin();
  return jsonb_build_object(
    'refunds', coalesce((
      select jsonb_agg(private.refund_document(r) order by r.updated_at, r.id)
      from (select * from private.refunds where state in ('processing', 'uncertain')
        order by updated_at, id limit 26 offset row_offset) r
    ), '[]'::jsonb),
    'legacy_reviews', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.requested_at, r.booking_id)
      from (select req.*, b.confirmed_event_title as event_title, b.confirmed_at, b.confirmed_starts_at,
          a.amount_minor
        from private.legacy_refund_reviews req join public.bookings b on b.id = req.booking_id
        left join public.payment_attempts a on a.booking_id = req.booking_id and a.state = 'succeeded'
        where req.state = 'pending' order by req.requested_at, req.booking_id limit 26 offset row_offset) r
    ), '[]'::jsonb),
    'notification_failures', coalesce((
      select jsonb_agg(to_jsonb(j) order by j.completed_at desc, j.id)
      from (select n.id, n.kind, n.channel, n.attempts, n.completed_at, a.error_code
        from private.notification_jobs n join private.notification_attempts a on a.job_id = n.id and a.attempt = n.attempts
        where n.state = 'failed' order by n.completed_at desc, n.id limit 26 offset row_offset) j
    ), '[]'::jsonb)
  );
end;
$$;

-- Existing confirmed purchases can still receive a future attendance reminder.
select private.enqueue_reminder(b, s)
from public.bookings b join public.event_sessions s on s.id = b.session_id
where b.state = 'confirmed' and s.starts_at > clock_timestamp();

create or replace function private.admission_events()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  admin boolean := public.has_role('admin');
  host boolean := private.approved_host();
begin
  if auth.uid() is null or not (admin or host) then
    raise exception 'Event management access required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', e.id, 'title', e.title,
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'starts_at', s.starts_at)
      order by s.starts_at, s.id) from public.event_sessions s where s.event_id = e.id and s.starts_at is not null and s.canceled_at is null), '[]'::jsonb)
    ) order by e.title, e.id)
    from public.events e where admin or e.host_id = auth.uid()), '[]'::jsonb);
end;
$$;

create or replace function private.confirmed_bookings(p_page integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_role('customer') then
    raise exception 'Customer access required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(recent) order by recent.confirmed_at desc, recent.id)
    from (
      select b.id, b.confirmed_event_title as event_title, b.confirmed_venue as venue_name,
        coalesce(s.starts_at, b.confirmed_starts_at) as starts_at, b.confirmed_at
      from public.bookings b join public.event_sessions s on s.id = b.session_id where b.customer_id = auth.uid() and b.state = 'confirmed'
      order by b.confirmed_at desc, b.id limit 26 offset (greatest(1, least(p_page, 1000)) - 1) * 25
    ) recent), '[]'::jsonb);
end;
$$;

revoke execute on function
  private.require_customer(),
  private.require_admin(),
  private.lock_session(uuid),
  private.policy_document(private.refund_policies),
  private.current_refund_policy(uuid),
  private.enqueue_notice(uuid,uuid,uuid,text,text,uuid,uuid,integer,text,text,timestamptz),
  private.enqueue_reminder(public.bookings,public.event_sessions),
  private.purchase_completed(),
  private.item_allocation(public.booking_items,public.bookings,timestamptz),
  private.free_seats(uuid,uuid,timestamptz,integer),
  private.ga_remaining(uuid,uuid,timestamptz),
  private.insert_hold(uuid,uuid,uuid,uuid,jsonb,uuid[],jsonb,timestamptz),
  private.allocate_waitlist(uuid,timestamptz),
  private.expire_session_at(uuid,timestamptz),
  private.booking_json_baseline(uuid),
  private.booking_json(uuid),
  private.waitlist_document(private.waitlist_entries),
  private.booking_schedule(uuid),
  private.refund_document(private.refunds),
  private.refund_options(public.bookings,timestamptz),
  private.record_refund_state(private.refunds,text,text,uuid,uuid,text),
  private.owned_operational_event(uuid),
  private.ticket_usable(public.bookings,public.event_sessions,text),
  private.notice_is_current(private.notification_jobs,timestamptz)
from public, anon, authenticated, service_role;

revoke execute on function private.begin_demo_payment(uuid, uuid, integer, uuid), public.begin_demo_payment(uuid, uuid, integer, uuid)
from public, anon, authenticated, service_role;
grant execute on function private.begin_demo_payment(uuid, uuid, integer, uuid), public.begin_demo_payment(uuid, uuid, integer, uuid) to authenticated;

create function public.list_waitlist(p_page integer, p_entry uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.list_waitlist(p_page, p_entry)
$$;

revoke execute on function private.list_waitlist(integer, uuid), public.list_waitlist(integer, uuid)
from public, anon, authenticated, service_role;
grant execute on function private.list_waitlist(integer, uuid), public.list_waitlist(integer, uuid) to authenticated;

create function public.join_waitlist(p_session uuid, p_category uuid, p_quantity integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.join_waitlist(p_session, p_category, p_quantity)
$$;

revoke execute on function private.join_waitlist(uuid, uuid, integer), public.join_waitlist(uuid, uuid, integer)
from public, anon, authenticated, service_role;
grant execute on function private.join_waitlist(uuid, uuid, integer), public.join_waitlist(uuid, uuid, integer) to authenticated;

create function public.respond_to_waitlist(p_entry uuid, p_action text)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.respond_to_waitlist(p_entry, p_action)
$$;

revoke execute on function private.respond_to_waitlist(uuid, text), public.respond_to_waitlist(uuid, text)
from public, anon, authenticated, service_role;
grant execute on function private.respond_to_waitlist(uuid, text), public.respond_to_waitlist(uuid, text) to authenticated;

create function public.booking_care(p_booking uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.booking_care(p_booking)
$$;

revoke execute on function private.booking_care(uuid), public.booking_care(uuid)
from public, anon, authenticated, service_role;
grant execute on function private.booking_care(uuid), public.booking_care(uuid) to authenticated;

create function public.request_legacy_review(p_booking uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.request_legacy_review(p_booking)
$$;

revoke execute on function private.request_legacy_review(uuid), public.request_legacy_review(uuid)
from public, anon, authenticated, service_role;
grant execute on function private.request_legacy_review(uuid), public.request_legacy_review(uuid) to authenticated;

create function public.review_legacy_refund(p_booking uuid, p_action text, p_cutoff integer, p_percent integer, p_note text)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.review_legacy_refund(p_booking, p_action, p_cutoff, p_percent, p_note)
$$;

revoke execute on function private.review_legacy_refund(uuid, text, integer, integer, text), public.review_legacy_refund(uuid, text, integer, integer, text)
from public, anon, authenticated, service_role;
grant execute on function private.review_legacy_refund(uuid, text, integer, integer, text), public.review_legacy_refund(uuid, text, integer, integer, text) to authenticated;

create function public.request_refund(p_booking uuid, p_key uuid, p_tickets uuid[], p_mode text, p_amount bigint, p_change uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.request_refund(p_booking, p_key, p_tickets, p_mode, p_amount, p_change)
$$;

revoke execute on function private.request_refund(uuid, uuid, uuid[], text, bigint, uuid), public.request_refund(uuid, uuid, uuid[], text, bigint, uuid)
from public, anon, authenticated, service_role;
grant execute on function private.request_refund(uuid, uuid, uuid[], text, bigint, uuid), public.request_refund(uuid, uuid, uuid[], text, bigint, uuid) to authenticated;

create function public.playable_refund(p_booking uuid, p_refund uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.playable_refund(p_booking, p_refund)
$$;

revoke execute on function private.playable_refund(uuid, uuid), public.playable_refund(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function private.playable_refund(uuid, uuid), public.playable_refund(uuid, uuid) to authenticated;

create function public.record_refund_callback(p_reference uuid, p_refund uuid, p_amount bigint, p_currency text, p_outcome text)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.record_refund_callback(p_reference, p_refund, p_amount, p_currency, p_outcome)
$$;

revoke execute on function private.record_refund_callback(uuid, uuid, bigint, text, text), public.record_refund_callback(uuid, uuid, bigint, text, text)
from public, anon, authenticated, service_role;
grant execute on function private.record_refund_callback(uuid, uuid, bigint, text, text), public.record_refund_callback(uuid, uuid, bigint, text, text) to service_role;

create function public.resolve_refund(p_refund uuid, p_outcome text, p_note text, p_reference uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.resolve_refund(p_refund, p_outcome, p_note, p_reference)
$$;

revoke execute on function private.resolve_refund(uuid, text, text, uuid), public.resolve_refund(uuid, text, text, uuid)
from public, anon, authenticated, service_role;
grant execute on function private.resolve_refund(uuid, text, text, uuid), public.resolve_refund(uuid, text, text, uuid) to authenticated;

create function public.accept_reschedule(p_booking uuid, p_change uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.accept_reschedule(p_booking, p_change)
$$;

revoke execute on function private.accept_reschedule(uuid, uuid), public.accept_reschedule(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function private.accept_reschedule(uuid, uuid), public.accept_reschedule(uuid, uuid) to authenticated;

create function public.event_operations(p_event uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.event_operations(p_event)
$$;

revoke execute on function private.event_operations(uuid), public.event_operations(uuid)
from public, anon, authenticated, service_role;
grant execute on function private.event_operations(uuid), public.event_operations(uuid) to authenticated;

create function public.save_refund_policy(p_event uuid, p_expected uuid, p_hours integer, p_percent integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.save_refund_policy(p_event, p_expected, p_hours, p_percent)
$$;

revoke execute on function private.save_refund_policy(uuid, uuid, integer, integer), public.save_refund_policy(uuid, uuid, integer, integer)
from public, anon, authenticated, service_role;
grant execute on function private.save_refund_policy(uuid, uuid, integer, integer), public.save_refund_policy(uuid, uuid, integer, integer) to authenticated;

create function public.change_schedule(p_event uuid, p_key uuid, p_session uuid, p_action text, p_reason text, p_new_start timestamptz, p_expected jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.change_schedule(p_event, p_key, p_session, p_action, p_reason, p_new_start, p_expected)
$$;

revoke execute on function private.change_schedule(uuid, uuid, uuid, text, text, timestamptz, jsonb), public.change_schedule(uuid, uuid, uuid, text, text, timestamptz, jsonb)
from public, anon, authenticated, service_role;
grant execute on function private.change_schedule(uuid, uuid, uuid, text, text, timestamptz, jsonb), public.change_schedule(uuid, uuid, uuid, text, text, timestamptz, jsonb) to authenticated;

create function public.run_waitlist_sweep(p_limit integer)
returns integer language sql security invoker set search_path = '' as $$
  select private.run_waitlist_sweep(p_limit)
$$;

revoke execute on function private.run_waitlist_sweep(integer), public.run_waitlist_sweep(integer)
from public, anon, authenticated, service_role;
grant execute on function private.run_waitlist_sweep(integer), public.run_waitlist_sweep(integer) to service_role;

create function public.deliver_notices(p_limit integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.deliver_notices(p_limit)
$$;

revoke execute on function private.deliver_notices(integer), public.deliver_notices(integer)
from public, anon, authenticated, service_role;
grant execute on function private.deliver_notices(integer), public.deliver_notices(integer) to service_role;

create function public.notification_inbox(p_page integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.notification_inbox(p_page)
$$;

revoke execute on function private.notification_inbox(integer), public.notification_inbox(integer)
from public, anon, authenticated, service_role;
grant execute on function private.notification_inbox(integer), public.notification_inbox(integer) to authenticated;

create function public.read_notification(p_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.read_notification(p_id)
$$;

revoke execute on function private.read_notification(uuid), public.read_notification(uuid)
from public, anon, authenticated, service_role;
grant execute on function private.read_notification(uuid), public.read_notification(uuid) to authenticated;

create function public.post_purchase_review(p_page integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.post_purchase_review(p_page)
$$;

revoke execute on function private.post_purchase_review(integer), public.post_purchase_review(integer)
from public, anon, authenticated, service_role;
grant execute on function private.post_purchase_review(integer), public.post_purchase_review(integer) to authenticated;

create or replace view public.event_details with(security_invoker=true) as
select e.*, (select jsonb_build_object('name',v.name,'address',v.address,'city',v.city) from public.event_venues v where v.event_id=e.id) as venue,
 coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'starts_at',s.starts_at,'ends_at',s.ends_at,'canceled_at',s.canceled_at) order by s.id) from public.event_sessions s where s.event_id=e.id),'[]'::jsonb) as sessions,
 coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'price_minor',t.price_minor,'capacity',t.capacity) order by t.id) from public.event_ticket_categories t where t.event_id=e.id),'[]'::jsonb) as tickets,
 (select path from public.event_posters p where p.event_id=e.id) as poster,
 (select min(starts_at) from public.event_sessions s where s.event_id=e.id and s.canceled_at is null and s.ends_at>now()) as next_session,
 (select min(price_minor) from public.event_ticket_categories t where t.event_id=e.id) as starting_price
from public.events e;
create or replace function public.search_events(p_query text default '',p_category text default '',p_location text default '',p_date date default null,p_page integer default 1)
returns jsonb language sql stable security invoker set search_path='' as $$
 with matches as (
  select d.* from public.event_details d where d.status='published' and d.next_session is not null
  and (p_query='' or strpos(lower(d.title),lower(p_query))>0)
  and (p_category='' or d.category=p_category)
  and (p_location='' or strpos(lower(d.venue->>'city'),lower(p_location))>0)
  and (p_date is null or exists(select 1 from public.event_sessions s where s.event_id=d.id and s.canceled_at is null and s.starts_at>=p_date::timestamp at time zone 'Asia/Dhaka' and s.starts_at<(p_date+1)::timestamp at time zone 'Asia/Dhaka'))
 ), page as (select * from matches order by next_session,id limit 12 offset ((greatest(1,least(coalesce(p_page,1),1000))-1)*12))
 select jsonb_build_object('events',coalesce((select jsonb_agg(to_jsonb(page) order by next_session,id) from page),'[]'::jsonb),'total',(select count(*) from matches),'page',greatest(1,least(coalesce(p_page,1),1000)),'pageSize',12);
$$;

commit;
