begin;

create table public.promo_campaigns (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id),
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$'),
  kind text not null check (kind in ('fixed', 'percent')),
  value bigint not null check (
    (kind = 'fixed' and value between 1 and 20000000000)
    or (kind = 'percent' and value between 1 and 100)
  ),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  minimum_subtotal_minor bigint not null check (minimum_subtotal_minor between 0 and 20000000000),
  usage_limit integer check (usage_limit > 0),
  per_customer_limit integer check (per_customer_limit > 0),
  enabled boolean not null,
  version integer not null default 1,
  unique (event_id, code),
  check (isfinite(starts_at) and isfinite(ends_at) and starts_at < ends_at)
);

alter table public.bookings drop constraint bookings_state_check;
alter table public.bookings
  add constraint bookings_state_check check (state in ('pending', 'canceled', 'expired', 'confirmed')),
  add column applied_promo_id uuid references public.promo_campaigns(id),
  add column applied_promo_code text,
  add column applied_promo_version integer,
  add column quote_version integer not null default 1,
  add column discount_minor bigint not null default 0 check (discount_minor between 0 and total_minor),
  add column confirmed_at timestamptz,
  add column confirmed_event_title text,
  add column confirmed_venue text,
  add column confirmed_starts_at timestamptz,
  add constraint confirmed_booking_snapshot check (
    state <> 'confirmed' or (
      confirmed_at is not null and confirmed_event_title is not null
      and confirmed_venue is not null and confirmed_starts_at is not null
    )
  );
create index bookings_session_confirmed on public.bookings(session_id) where state = 'confirmed';
create index bookings_applied_promo on public.bookings(applied_promo_id) where applied_promo_id is not null;
alter table public.booking_history drop constraint booking_history_state_check;
alter table public.booking_history add constraint booking_history_state_check
  check (state in ('pending', 'canceled', 'expired', 'confirmed'));
create unique index booking_confirmed_once on public.booking_history(booking_id) where state = 'confirmed';

create table public.payment_attempts (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id),
  idempotency_key uuid not null,
  quote_version integer not null,
  provider text not null default 'demo' check (provider = 'demo'),
  state text not null default 'pending' check (state in ('pending', 'failed', 'expired', 'succeeded')),
  currency text not null check (currency = 'BDT'),
  subtotal_minor bigint not null check (subtotal_minor between 0 and 20000000000),
  discount_minor bigint not null check (discount_minor between 0 and subtotal_minor),
  amount_minor bigint generated always as (subtotal_minor - discount_minor) stored,
  promo_code text,
  expires_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (booking_id, idempotency_key)
);
create unique index one_pending_payment on public.payment_attempts(booking_id) where state = 'pending';
create unique index one_accepted_payment on public.payment_attempts(booking_id) where state = 'succeeded';
create index payment_attempts_booking_recent on public.payment_attempts(booking_id, created_at desc);

create table public.promo_redemptions (
  attempt_id uuid primary key references public.payment_attempts(id),
  campaign_id uuid not null references public.promo_campaigns(id),
  customer_id uuid not null references auth.users(id),
  state text not null default 'reserved' check (state in ('reserved', 'redeemed', 'released')),
  updated_at timestamptz not null default clock_timestamp()
);
create index promo_live_claims on public.promo_redemptions(campaign_id, customer_id)
  where state in ('reserved', 'redeemed');
create index promo_redemption_customer on public.promo_redemptions(customer_id);

create table public.payment_receipts (
  provider_event_id uuid primary key,
  attempt_id uuid not null references public.payment_attempts(id),
  outcome text not null check (outcome in ('succeeded', 'failed')),
  amount_minor bigint not null check (amount_minor between 0 and 20000000000),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  result text not null check (result in ('confirmed', 'failed', 'ignored', 'reconciliation')),
  reason text check (reason in (
    'amount_mismatch', 'currency_mismatch', 'hold_expired', 'hold_released',
    'session_unavailable', 'already_paid', 'attempt_closed'
  )),
  received_at timestamptz not null,
  check ((result = 'reconciliation') = (reason is not null))
);
create index payment_receipts_attempt on public.payment_receipts(attempt_id, received_at desc);
create index payment_reconciliation_recent on public.payment_receipts(received_at desc, provider_event_id)
  where result = 'reconciliation';

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.booking_items(id),
  admission_number integer not null check (admission_number between 1 and 20),
  -- A version-4 UUID supplies 122 random bits. The credential has no encoded user data.
  code text not null unique default upper(replace(gen_random_uuid()::text, '-', ''))
    check (code ~ '^[0-9A-F]{32}$'),
  status text not null default 'valid' check (status in ('valid', 'canceled')),
  unique (item_id, admission_number)
);
create table public.ticket_check_ins (
  ticket_id uuid primary key references public.tickets(id),
  session_id uuid not null references public.event_sessions(id),
  operator_id uuid not null references auth.users(id),
  checked_in_at timestamptz not null default clock_timestamp()
);
create index ticket_check_ins_session on public.ticket_check_ins(session_id);
create index ticket_check_ins_operator on public.ticket_check_ins(operator_id);

alter table public.promo_campaigns enable row level security;
alter table public.promo_redemptions enable row level security;
alter table public.payment_attempts enable row level security;
alter table public.payment_receipts enable row level security;
alter table public.tickets enable row level security;
alter table public.ticket_check_ins enable row level security;
revoke all on public.promo_campaigns, public.promo_redemptions, public.payment_attempts,
  public.payment_receipts, public.tickets, public.ticket_check_ins
  from public, anon, authenticated, service_role;

-- All checkout writes use the reservation event lock. Expiry also releases claims,
-- and quota queries exclude overdue claims even before their rows are swept.
create function private.expire_payment_attempts(p_session uuid, p_stamp timestamptz)
returns void language sql set search_path = '' as $$
  with expired as (
    update public.payment_attempts a set state = 'expired'
    from public.bookings b
    where b.id = a.booking_id and b.session_id = p_session and a.state = 'pending'
      and (a.expires_at <= p_stamp or b.state in ('canceled', 'expired'))
    returning a.id
  )
  update public.promo_redemptions set state = 'released', updated_at = p_stamp
  where attempt_id in (select id from expired) and state = 'reserved';
$$;

create or replace function private.expire_session(p_session uuid)
returns void language plpgsql set search_path = '' as $$
declare
  stamp timestamptz := clock_timestamp();
begin
  update public.bookings set state = 'expired'
  where session_id = p_session and state = 'pending' and expires_at <= stamp;
  perform private.expire_payment_attempts(p_session, stamp);
end;
$$;

create function private.owns_checkout(p_id uuid)
returns public.bookings language plpgsql set search_path = '' as $$
declare
  b public.bookings;
begin
  if auth.uid() is null or not public.has_role('customer') then
    raise exception 'Customer access required.' using errcode = '42501';
  end if;
  select * into b from public.bookings where id = p_id and customer_id = auth.uid();
  if not found then raise exception 'Reservation unavailable.' using errcode = 'P0002'; end if;
  return b;
end;
$$;

create function private.lock_checkout(p_id uuid)
returns public.bookings language plpgsql set search_path = '' as $$
declare
  b public.bookings := private.owns_checkout(p_id);
begin
  perform 1 from public.events where id = b.event_id for update;
  perform private.expire_session(b.session_id);
  select * into b from public.bookings where id = p_id;
  return b;
end;
$$;

create function private.checkout_open(b public.bookings, stamp timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select b.state = 'pending' and b.expires_at > stamp and exists (
    select 1 from public.events e join public.event_sessions s on s.event_id = e.id
    where e.id = b.event_id and s.id = b.session_id and e.status = 'published' and s.starts_at > stamp
  );
$$;

create function private.attempt_json(a public.payment_attempts)
returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(a) - 'idempotency_key';
$$;

create or replace function private.booking_json(p_id uuid)
returns jsonb language sql set search_path = '' as $$
  select jsonb_build_object(
    'id', b.id, 'event_id', b.event_id, 'session_id', b.session_id,
    'event_title', coalesce(b.confirmed_event_title, e.title),
    'venue_name', coalesce(b.confirmed_venue, v.name), 'starts_at', coalesce(b.confirmed_starts_at, s.starts_at),
    'state', b.state, 'created_at', b.created_at, 'expires_at', b.expires_at, 'confirmed_at', b.confirmed_at,
    'server_now', clock_timestamp(), 'checkout_open', private.checkout_open(b, clock_timestamp()),
    'subtotal_minor', b.total_minor, 'discount_minor', b.discount_minor,
    'total_minor', b.total_minor - b.discount_minor, 'currency', b.currency,
    'promo_code', b.applied_promo_code, 'quote_version', b.quote_version,
    'items', coalesce((select jsonb_agg(to_jsonb(i) - 'booking_id' order by i.label, i.id)
      from public.booking_items i where i.booking_id = b.id), '[]'::jsonb),
    'payment', (select private.attempt_json(a) from public.payment_attempts a
      where a.booking_id = b.id order by a.created_at desc, a.id limit 1),
    'reconciliation', (select jsonb_build_object(
      'reference', r.provider_event_id, 'reason', r.reason, 'received_at', r.received_at
      ) from public.payment_receipts r join public.payment_attempts a on a.id = r.attempt_id
      where a.booking_id = b.id and r.result = 'reconciliation'
      order by r.received_at desc, r.provider_event_id limit 1)
  )
  from public.bookings b
  join public.events e on e.id = b.event_id
  join public.event_sessions s on s.id = b.session_id
  left join public.event_venues v on v.event_id = b.event_id
  where b.id = p_id;
$$;

create or replace function private.reservation(p_id uuid, p_release boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.lock_checkout(p_id);
begin
  if p_release and b.state = 'pending' then
    update public.bookings set state = 'canceled' where id = p_id;
    perform private.expire_payment_attempts(b.session_id, clock_timestamp());
  end if;
  return private.booking_json(p_id);
end;
$$;

-- Management and check-in share the same protected role and event-ownership test.
create function private.managed_event(p_event uuid)
returns public.events language plpgsql set search_path = '' as $$
declare
  e public.events;
begin
  select * into e from public.events where id = p_event;
  if not found or auth.uid() is null or not (
    public.has_role('admin') or (e.host_id = auth.uid() and private.approved_host())
  ) then
    raise exception 'Event management access required.' using errcode = '42501';
  end if;
  return e;
end;
$$;

create function private.list_promos(p_event uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.managed_event(p_event);
  return coalesce((select jsonb_agg(to_jsonb(c) order by c.code)
    from public.promo_campaigns c where c.event_id = p_event), '[]'::jsonb);
end;
$$;

create function private.save_promo(p_event uuid, p_id uuid, p_version integer, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  draft public.promo_campaigns;
  saved public.promo_campaigns;
begin
  perform private.managed_event(p_event);
  perform 1 from public.events where id = p_event for update;
  draft := jsonb_populate_record(null::public.promo_campaigns, p_data);
  draft.code := upper(btrim(draft.code));
  if p_id is null then
    insert into public.promo_campaigns(
      event_id, code, kind, value, starts_at, ends_at, minimum_subtotal_minor,
      usage_limit, per_customer_limit, enabled
    ) values (
      p_event, draft.code, draft.kind, draft.value, draft.starts_at, draft.ends_at, draft.minimum_subtotal_minor,
      draft.usage_limit, draft.per_customer_limit, draft.enabled
    ) returning * into saved;
  else
    update public.promo_campaigns
    set code = draft.code, kind = draft.kind, value = draft.value,
      starts_at = draft.starts_at, ends_at = draft.ends_at,
      minimum_subtotal_minor = draft.minimum_subtotal_minor,
      usage_limit = draft.usage_limit, per_customer_limit = draft.per_customer_limit,
      enabled = draft.enabled, version = version + 1
    where id = p_id and event_id = p_event and version = p_version returning * into saved;
    if not found then
      raise exception 'The campaign changed. Reload before saving.' using errcode = 'PT409';
    end if;
  end if;
  return to_jsonb(saved);
exception when unique_violation then
  raise exception 'This event already has that promo code.' using errcode = 'PT409';
end;
$$;

create function private.promo_discount(b public.bookings, c public.promo_campaigns, stamp timestamptz)
returns bigint language plpgsql set search_path = '' as $$
declare
  claimed bigint;
  claimed_by_customer bigint;
  discount bigint;
begin
  if c.id is null or c.event_id <> b.event_id or not c.enabled then
    raise exception 'This promo code is unavailable for this event.' using errcode = 'PT422';
  end if;
  if stamp < c.starts_at or stamp >= c.ends_at then
    raise exception 'This promo code is outside its campaign dates.' using errcode = 'PT422';
  end if;
  if b.total_minor < c.minimum_subtotal_minor then
    raise exception 'This reservation does not meet the promo minimum subtotal.' using errcode = 'PT422';
  end if;
  if c.usage_limit is not null or c.per_customer_limit is not null then
    select count(*), count(*) filter (where r.customer_id = b.customer_id)
    into claimed, claimed_by_customer
    from public.promo_redemptions r
    join public.payment_attempts a on a.id = r.attempt_id
    join public.bookings held on held.id = a.booking_id
    where r.campaign_id = c.id and (
      r.state = 'redeemed' or (
        r.state = 'reserved' and a.state = 'pending' and a.expires_at > stamp
        and held.state = 'pending' and held.expires_at > stamp
      )
    );
    if claimed >= c.usage_limit then
      raise exception 'All uses of this promo code have been claimed.' using errcode = 'PT422';
    end if;
    if claimed_by_customer >= c.per_customer_limit then
      raise exception 'You reached the per-customer limit for this promo code.' using errcode = 'PT422';
    end if;
  end if;
  discount := case when c.kind = 'fixed' then c.value else b.total_minor * c.value / 100 end;
  return least(b.total_minor, discount);
end;
$$;

create function private.apply_checkout_promo(p_id uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.lock_checkout(p_id);
  c public.promo_campaigns;
  stamp timestamptz := clock_timestamp();
  discount bigint := 0;
begin
  if not private.checkout_open(b, stamp) then
    raise exception 'This reservation can no longer be paid.' using errcode = 'PT409';
  end if;
  if exists (select 1 from public.payment_attempts where booking_id = p_id and state = 'pending') then
    raise exception 'Finish the current payment attempt before changing the promo code.' using errcode = 'PT409';
  end if;
  if p_code is not null then
    select * into c from public.promo_campaigns where event_id = b.event_id and code = upper(btrim(p_code));
    discount := private.promo_discount(b, c, stamp);
  end if;
  if (b.applied_promo_id, b.applied_promo_version) is distinct from (c.id, c.version) then
    update public.bookings set applied_promo_id = c.id, applied_promo_code = c.code,
      applied_promo_version = c.version, discount_minor = discount, quote_version = quote_version + 1
    where id = p_id;
  end if;
  return private.booking_json(p_id);
end;
$$;

create function private.begin_demo_payment(p_id uuid, p_key uuid, p_quote_version integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.lock_checkout(p_id);
  a public.payment_attempts;
  c public.promo_campaigns;
  stamp timestamptz := clock_timestamp();
  starts timestamptz;
begin
  if p_key is null or p_quote_version is null then
    raise exception 'Payment retry key and quote version required.' using errcode = '22023';
  end if;
  select * into a from public.payment_attempts where booking_id = p_id and idempotency_key = p_key;
  if found then
    if a.quote_version <> p_quote_version then
      raise exception 'This retry key belongs to an earlier quote.' using errcode = 'PT409';
    end if;
    return private.attempt_json(a);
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
    booking_id, idempotency_key, quote_version, currency, subtotal_minor, discount_minor, promo_code, expires_at
  ) values (
    p_id, p_key, p_quote_version, b.currency, b.total_minor, b.discount_minor, b.applied_promo_code, least(b.expires_at, starts)
  ) returning * into a;
  if c.id is not null then
    insert into public.promo_redemptions(attempt_id, campaign_id, customer_id)
    values (a.id, c.id, b.customer_id);
  end if;
  return private.attempt_json(a);
end;
$$;

create function private.receipt_json(r public.payment_receipts)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'reference', r.provider_event_id, 'result', r.result, 'reason', r.reason, 'received_at', r.received_at
  );
$$;

-- This entry point is callable only with the backend service key after signature verification.
-- The provider event lock precedes the event row lock, including replays with altered references.
create function private.record_demo_callback(
  p_provider_event uuid, p_attempt uuid, p_booking uuid, p_amount bigint, p_currency text, p_outcome text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.payment_receipts;
  a public.payment_attempts;
  b public.bookings;
  stamp timestamptz;
  result text;
  reason text;
begin
  if p_provider_event is null or p_attempt is null or p_booking is null
    or p_amount is null or p_amount not between 0 and 20000000000
    or p_currency is null or p_currency !~ '^[A-Z]{3}$'
    or p_outcome is null or p_outcome not in ('succeeded', 'failed') then
    raise exception 'Invalid payment result.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('demo-payment:' || p_provider_event::text, 0));
  select * into a from public.payment_attempts where id = p_attempt and booking_id = p_booking;
  if not found then raise exception 'Payment attempt unavailable.' using errcode = 'P0002'; end if;

  select * into r from public.payment_receipts where provider_event_id = p_provider_event;
  if found then
    if (r.attempt_id, r.amount_minor, r.currency, r.outcome) is distinct from
       (p_attempt, p_amount, p_currency, p_outcome) then
      raise exception 'This provider reference was already used for a different result.' using errcode = 'PT409';
    end if;
    return private.receipt_json(r);
  end if;

  select * into b from public.bookings where id = p_booking;
  perform 1 from public.events where id = b.event_id for update;
  perform private.expire_session(b.session_id);
  select * into b from public.bookings where id = p_booking;
  select * into a from public.payment_attempts where id = p_attempt;
  stamp := clock_timestamp();

  if p_currency <> a.currency then
    reason := 'currency_mismatch';
  elsif p_amount <> a.amount_minor then
    reason := 'amount_mismatch';
  elsif p_outcome = 'succeeded' then
    reason := case
      when b.state = 'confirmed' then 'already_paid'
      when b.state = 'canceled' then 'hold_released'
      when b.state = 'expired' or b.expires_at <= stamp then 'hold_expired'
      when not private.checkout_open(b, stamp) then 'session_unavailable'
      when a.state <> 'pending' or a.expires_at <= stamp then 'attempt_closed'
    end;
  end if;

  if reason is not null then
    result := 'reconciliation';
  elsif p_outcome = 'failed' then
    if a.state = 'pending' then
      update public.payment_attempts set state = 'failed' where id = a.id;
      update public.promo_redemptions set state = 'released', updated_at = stamp
      where attempt_id = a.id and state = 'reserved';
      result := 'failed';
    else
      result := 'ignored';
    end if;
  else
    update public.payment_attempts set state = 'succeeded' where id = a.id;
    if a.promo_code is not null then
      update public.promo_redemptions set state = 'redeemed', updated_at = stamp
      where attempt_id = a.id and state = 'reserved';
      if not found then raise exception 'Missing payment promo claim.'; end if;
    end if;
    update public.bookings held set state = 'confirmed', confirmed_at = stamp,
      confirmed_event_title = e.title, confirmed_starts_at = s.starts_at,
      confirmed_venue = coalesce(v.name, ''),
      discount_minor = a.discount_minor, applied_promo_code = a.promo_code
    from public.events e
    join public.event_sessions s on s.event_id = e.id
    left join public.event_venues v on v.event_id = e.id
    where held.id = b.id and e.id = b.event_id and s.id = b.session_id;

    insert into public.tickets(item_id, admission_number)
    select i.id, admission.number
    from public.booking_items i cross join lateral generate_series(1, i.quantity) admission(number)
    where i.booking_id = b.id;
    result := 'confirmed';
  end if;
  insert into public.payment_receipts(
    provider_event_id, attempt_id, outcome, amount_minor, currency, result, reason, received_at
  ) values (p_provider_event, p_attempt, p_outcome, p_amount, p_currency, result, reason, stamp)
  returning * into r;
  return private.receipt_json(r);
end;
$$;

create function private.ticket_details(p_booking uuid, p_ticket uuid)
returns setof jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', t.id, 'booking_id', b.id, 'event_title', b.confirmed_event_title, 'venue_name', b.confirmed_venue,
    'starts_at', b.confirmed_starts_at, 'session_id', b.session_id, 'label', i.label,
    'category_name', i.category_name, 'is_numbered', i.seat_id is not null,
    'admission_number', t.admission_number, 'code', t.code, 'status', t.status,
    'checked_in_at', ci.checked_in_at
  )
  from public.tickets t join public.booking_items i on i.id = t.item_id
  join public.bookings b on b.id = i.booking_id
  left join public.ticket_check_ins ci on ci.ticket_id = t.id
  where b.state = 'confirmed' and b.customer_id = auth.uid()
    and (p_booking is null or b.id = p_booking) and (p_ticket is null or t.id = p_ticket)
  order by i.label, i.id, t.admission_number;
$$;

create function private.booking_tickets(p_booking uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform private.owns_checkout(p_booking);
  return coalesce((select jsonb_agg(t) from private.ticket_details(p_booking, null) t), '[]'::jsonb);
end;
$$;

create function private.owned_ticket(p_ticket uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  details jsonb;
begin
  if auth.uid() is null or not public.has_role('customer') then
    raise exception 'Customer access required.' using errcode = '42501';
  end if;
  if p_ticket is not null then select t into details from private.ticket_details(null, p_ticket) t; end if;
  if details is null then raise exception 'Ticket unavailable.' using errcode = 'P0002'; end if;
  return details;
end;
$$;

create function private.confirmed_bookings(p_page integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_role('customer') then
    raise exception 'Customer access required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(recent) order by recent.confirmed_at desc, recent.id)
    from (
      select b.id, b.confirmed_event_title as event_title, b.confirmed_venue as venue_name,
        b.confirmed_starts_at as starts_at, b.confirmed_at
      from public.bookings b where b.customer_id = auth.uid() and b.state = 'confirmed'
      order by b.confirmed_at desc, b.id limit 26 offset (greatest(1, least(p_page, 1000)) - 1) * 25
    ) recent), '[]'::jsonb);
end;
$$;

create function private.admission_events()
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
      order by s.starts_at, s.id) from public.event_sessions s where s.event_id = e.id and s.starts_at is not null), '[]'::jsonb)
    ) order by e.title, e.id)
    from public.events e where admin or e.host_id = auth.uid()), '[]'::jsonb);
end;
$$;

create function private.check_in_ticket(p_event uuid, p_session uuid, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  credential text := upper(regexp_replace(coalesce(p_code, ''), '[[:space:]-]', '', 'g'));
  ticket record;
  checked timestamptz;
begin
  perform private.managed_event(p_event);
  if not exists (select 1 from public.event_sessions where id = p_session and event_id = p_event) then
    raise exception 'Session unavailable.' using errcode = 'P0002';
  end if;
  if credential !~ '^[0-9A-F]{32}$' then return jsonb_build_object('status', 'invalid'); end if;

  select t.id, t.status, b.session_id, b.state into ticket
  from public.tickets t join public.booking_items i on i.id = t.item_id
  join public.bookings b on b.id = i.booking_id
  where t.code = credential for update of t;
  if not found or ticket.status <> 'valid' or ticket.state <> 'confirmed' then
    return jsonb_build_object('status', 'invalid');
  end if;
  if ticket.session_id <> p_session then return jsonb_build_object('status', 'wrong_session'); end if;

  insert into public.ticket_check_ins(ticket_id, session_id, operator_id)
  values (ticket.id, p_session, auth.uid()) on conflict (ticket_id) do nothing
  returning checked_in_at into checked;
  if found then return jsonb_build_object('status', 'accepted', 'checked_in_at', checked); end if;
  select checked_in_at into checked from public.ticket_check_ins where ticket_id = ticket.id;
  return jsonb_build_object('status', 'already_checked_in', 'checked_in_at', checked);
end;
$$;

create function private.reconciliation_queue(p_page integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_role('admin') then
    raise exception 'Administrator access required.' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(recent) order by recent.received_at desc, recent.reference)
    from (
      select r.provider_event_id as reference, r.attempt_id, r.reason, r.received_at, r.outcome,
        r.amount_minor, r.currency, a.amount_minor as expected_amount_minor, a.currency as expected_currency,
        b.id as booking_id, b.state as booking_state, coalesce(b.confirmed_event_title, e.title) as event_title
      from public.payment_receipts r join public.payment_attempts a on a.id = r.attempt_id
      join public.bookings b on b.id = a.booking_id join public.events e on e.id = b.event_id
      where r.result = 'reconciliation'
      order by r.received_at desc, r.provider_event_id limit 26 offset (greatest(1, least(p_page, 1000)) - 1) * 25
    ) recent), '[]'::jsonb);
end;
$$;

create function private.playable_demo_payment(p_booking uuid, p_attempt uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings := private.lock_checkout(p_booking);
  a public.payment_attempts;
  stamp timestamptz := clock_timestamp();
begin
  select * into a from public.payment_attempts where id = p_attempt and booking_id = b.id;
  if not found then raise exception 'Payment attempt unavailable.' using errcode = 'P0002'; end if;
  if a.state <> 'pending' or a.expires_at <= stamp or not private.checkout_open(b, stamp) then
    raise exception 'This demo payment is closed. Refresh checkout for its status.' using errcode = 'PT409';
  end if;
  return private.attempt_json(a);
end;
$$;

-- Keep the same inventory lock order and treat a confirmed purchase as an
-- allocation for its session even after the original reservation deadline.
create function private.allocated(p_state text, p_expiry timestamptz, p_stamp timestamptz)
returns boolean language sql immutable set search_path = '' as $$
  select p_state = 'confirmed' or (p_state = 'pending' and p_expiry > p_stamp);
$$;

create or replace function private.session_availability(p_session uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.events; s public.event_sessions; stamp timestamptz;
begin
 select * into s from public.event_sessions where id=p_session;
 if not found then raise exception 'Session unavailable' using errcode='P0002'; end if;
 select * into e from public.events where id=s.event_id for update;
 if e.status<>'published' then raise exception 'Event unavailable' using errcode='P0002'; end if;
 select * into s from public.event_sessions where id=p_session;
 perform private.expire_session(s.id);
 stamp:=clock_timestamp();
 return jsonb_build_object('session_id',s.id,'server_now',stamp,'eligible',coalesce(s.starts_at>stamp,false),
 'preview','concert-hall-v1',
 'seats',coalesce((select jsonb_agg(jsonb_build_object('id',st.id,'category_id',st.category_id,'section',st.section,'row_label',st.row_label,'row_index',st.row_index,'seat_number',st.seat_number,'columns',st.columns,'label',st.label,
 'available',not exists(select 1 from public.booking_items i join public.bookings b on b.id=i.booking_id where i.seat_id=st.id and b.session_id=s.id and private.allocated(b.state,b.expires_at,stamp))) order by st.row_index,st.seat_number) from public.event_seats st where st.event_id=e.id),'[]'::jsonb),
 'categories',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'price_minor',t.price_minor,'kind',t.inventory_kind,'remaining',case when t.inventory_kind='general_admission' then greatest(0,t.capacity-coalesce((select sum(i.quantity) from public.booking_items i join public.bookings b on b.id=i.booking_id where i.category_id=t.id and b.session_id=s.id and private.allocated(b.state,b.expires_at,stamp)),0)) else null end) order by t.id) from public.event_ticket_categories t where t.event_id=e.id),'[]'::jsonb));
end; $$;

create or replace function private.create_reservation(p_session uuid,p_key uuid,p_seats uuid[],p_ga jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.events; s public.event_sessions; b public.bookings; canonical jsonb; ids uuid[]; item record; requested integer; used bigint; total bigint:=0; stamp timestamptz;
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
 if e.status<>'published' or s.starts_at is null or s.starts_at<=stamp then raise exception 'Session is not accepting reservations' using errcode='PT409'; end if;
 perform private.expire_session(s.id);
 if (select count(*) from public.event_seats st join public.event_ticket_categories t on t.id=st.category_id where st.id=any(ids) and st.event_id=e.id and t.inventory_kind='numbered' and t.price_minor is not null)<>cardinality(ids) then raise exception 'Invalid seat selection' using errcode='22023'; end if;
 if exists(select 1 from public.booking_items i join public.bookings booked on booked.id=i.booking_id where i.seat_id=any(ids) and booked.session_id=s.id and private.allocated(booked.state,booked.expires_at,stamp)) then raise exception 'A selected seat is unavailable' using errcode='PT409'; end if;
 for item in select * from jsonb_array_elements(p_ga) loop
  requested:=(item.value->>'quantity')::integer;
  if not exists(select 1 from public.event_ticket_categories t where t.id=(item.value->>'category_id')::uuid and t.event_id=e.id and t.inventory_kind='general_admission' and t.capacity is not null and t.price_minor is not null) then raise exception 'Invalid admission category' using errcode='22023'; end if;
  select coalesce(sum(i.quantity),0) into used from public.booking_items i join public.bookings booked on booked.id=i.booking_id where i.category_id=(item.value->>'category_id')::uuid and booked.session_id=s.id and private.allocated(booked.state,booked.expires_at,stamp);
  if used+requested>(select capacity from public.event_ticket_categories where id=(item.value->>'category_id')::uuid) then raise exception 'Not enough tickets remain' using errcode='PT409'; end if;
 end loop;
 insert into public.bookings(customer_id,event_id,session_id,idempotency_key,request,expires_at,total_minor) values(auth.uid(),e.id,s.id,p_key,canonical,stamp+private.hold_duration(),0) returning * into b;
 insert into public.booking_items(booking_id,category_id,seat_id,label,category_name,quantity,unit_price_minor)
 select b.id,t.id,st.id,st.section||' '||st.label,t.name,1,t.price_minor from public.event_seats st join public.event_ticket_categories t on t.id=st.category_id where st.id=any(ids);
 insert into public.booking_items(booking_id,category_id,label,category_name,quantity,unit_price_minor)
 select b.id,t.id,t.name,t.name,(x->>'quantity')::integer,t.price_minor from jsonb_array_elements(p_ga) x join public.event_ticket_categories t on t.id=(x->>'category_id')::uuid;
 select sum(quantity*unit_price_minor) into total from public.booking_items where booking_id=b.id;
 update public.bookings set total_minor=total where id=b.id;
 return private.booking_json(b.id);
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
    select 1 from public.booking_items i join public.bookings b on b.id=i.booking_id where i.category_id=old.id and private.allocated(b.state,b.expires_at,clock_timestamp()) group by b.session_id having sum(i.quantity)>coalesce(new.capacity,0)
   ) then raise exception 'Capacity is below allocated inventory' using errcode='PT409'; end if;
  end if;
 else
  if (new.starts_at is distinct from old.starts_at or new.ends_at is distinct from old.ends_at or new.event_id<>old.event_id) and exists(select 1 from public.bookings where session_id=old.id and private.allocated(state,expires_at,clock_timestamp())) then raise exception 'Allocated sessions cannot be rescheduled' using errcode='PT409'; end if;
 end if;
 return new;
end; $$;

create function private.guard_paid_venue()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.name, new.address, new.city, new.event_id) is distinct from
     (old.name, old.address, old.city, old.event_id) then
    perform 1 from public.events where id = old.event_id for update;
    if exists (select 1 from public.bookings where event_id = old.event_id and state = 'confirmed') then
      raise exception 'The venue has confirmed bookings.' using errcode = 'PT409';
    end if;
  end if;
  return new;
end;
$$;
create trigger guard_paid_venue before update on public.event_venues
for each row execute function private.guard_paid_venue();

create function public.list_promos(p_event uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.list_promos(p_event);
$$;
create function public.save_promo(p_event uuid, p_id uuid, p_version integer, p_data jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.save_promo(p_event, p_id, p_version, p_data);
$$;
create function public.apply_checkout_promo(p_id uuid, p_code text)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.apply_checkout_promo(p_id, p_code);
$$;
create function public.begin_demo_payment(p_id uuid, p_key uuid, p_quote_version integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.begin_demo_payment(p_id, p_key, p_quote_version);
$$;
create function public.playable_demo_payment(p_booking uuid, p_attempt uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.playable_demo_payment(p_booking, p_attempt);
$$;
create function public.record_demo_callback(p_provider_event uuid, p_attempt uuid, p_booking uuid, p_amount bigint, p_currency text, p_outcome text)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.record_demo_callback(p_provider_event, p_attempt, p_booking, p_amount, p_currency, p_outcome);
$$;
create function public.booking_tickets(p_booking uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.booking_tickets(p_booking);
$$;
create function public.owned_ticket(p_ticket uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.owned_ticket(p_ticket);
$$;
create function public.confirmed_bookings(p_page integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.confirmed_bookings(p_page);
$$;
create function public.admission_events()
returns jsonb language sql security invoker set search_path = '' as $$
  select private.admission_events();
$$;
create function public.check_in_ticket(p_event uuid, p_session uuid, p_code text)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.check_in_ticket(p_event, p_session, p_code);
$$;
create function public.reconciliation_queue(p_page integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select private.reconciliation_queue(p_page);
$$;

revoke all on function
  private.expire_payment_attempts(uuid, timestamptz),
  private.owns_checkout(uuid),
  private.lock_checkout(uuid),
  private.checkout_open(public.bookings, timestamptz),
  private.attempt_json(public.payment_attempts),
  private.managed_event(uuid),
  private.promo_discount(public.bookings, public.promo_campaigns, timestamptz),
  private.receipt_json(public.payment_receipts),
  private.ticket_details(uuid, uuid),
  private.allocated(text, timestamptz, timestamptz),
  private.guard_paid_venue(),
  private.list_promos(uuid),
  public.list_promos(uuid),
  private.save_promo(uuid, uuid, integer, jsonb),
  public.save_promo(uuid, uuid, integer, jsonb),
  private.apply_checkout_promo(uuid, text),
  public.apply_checkout_promo(uuid, text),
  private.begin_demo_payment(uuid, uuid, integer),
  public.begin_demo_payment(uuid, uuid, integer),
  private.playable_demo_payment(uuid, uuid),
  public.playable_demo_payment(uuid, uuid),
  private.record_demo_callback(uuid, uuid, uuid, bigint, text, text),
  public.record_demo_callback(uuid, uuid, uuid, bigint, text, text),
  private.booking_tickets(uuid),
  public.booking_tickets(uuid),
  private.owned_ticket(uuid),
  public.owned_ticket(uuid),
  private.confirmed_bookings(integer),
  public.confirmed_bookings(integer),
  private.admission_events(),
  public.admission_events(),
  private.check_in_ticket(uuid, uuid, text),
  public.check_in_ticket(uuid, uuid, text),
  private.reconciliation_queue(integer),
  public.reconciliation_queue(integer)
  from public, anon, authenticated, service_role;
grant execute on function
  private.list_promos(uuid),
  public.list_promos(uuid),
  private.save_promo(uuid, uuid, integer, jsonb),
  public.save_promo(uuid, uuid, integer, jsonb),
  private.apply_checkout_promo(uuid, text),
  public.apply_checkout_promo(uuid, text),
  private.begin_demo_payment(uuid, uuid, integer),
  public.begin_demo_payment(uuid, uuid, integer),
  private.playable_demo_payment(uuid, uuid),
  public.playable_demo_payment(uuid, uuid),
  private.booking_tickets(uuid),
  public.booking_tickets(uuid),
  private.owned_ticket(uuid),
  public.owned_ticket(uuid),
  private.confirmed_bookings(integer),
  public.confirmed_bookings(integer),
  private.admission_events(),
  public.admission_events(),
  private.check_in_ticket(uuid, uuid, text),
  public.check_in_ticket(uuid, uuid, text),
  private.reconciliation_queue(integer),
  public.reconciliation_queue(integer)
  to authenticated;
grant usage on schema private to service_role;
grant execute on function
  private.record_demo_callback(uuid, uuid, uuid, bigint, text, text),
  public.record_demo_callback(uuid, uuid, uuid, bigint, text, text)
  to service_role;

commit;
