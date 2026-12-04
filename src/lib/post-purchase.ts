import { z } from "zod";

const id = z.string().uuid();
const cutoff = z.number().int().min(0).max(8760);
const percent = z.number().int().min(0).max(100);
const minor = z.number().int().min(0).max(20_000_000_000);
const note = z.string().trim().min(1).max(1000);
const timestamp = z.iso.datetime({ offset: true });

export const refundMode = z.enum([
  "voluntary",
  "organizer_cancel",
  "declined_reschedule",
]);
export const refundOutcome = z.enum(["succeeded", "failed", "uncertain"]);
export const refundRequest = z.object({
  idempotency_key: id,
  ticket_ids: z.array(id).min(1).max(20),
  mode: refundMode,
  amount_minor: minor,
  change_id: id.nullable(),
});
export const refundCallback = z.strictObject({
  provider_reference: id,
  refund_id: id,
  amount_minor: minor.min(1),
  currency: z.literal("BDT"),
  outcome: refundOutcome,
});
export const bookingAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("refund"), ...refundRequest.shape }),
  z.object({ action: z.literal("legacy_review") }),
  z.object({ action: z.literal("accept"), change_id: id }),
  z.object({
    action: z.literal("demo"),
    refund_id: id,
    outcome: refundOutcome,
  }),
]);
export const waitlistAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("join"),
    session_id: id,
    category_id: id,
    quantity: z.number().int().min(1).max(20),
  }),
  z.object({ action: z.enum(["accept", "leave"]), entry_id: id }),
]);
export const operationsAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("policy"),
    expected_policy: id,
    cutoff_hours: cutoff,
    refund_percent: percent,
  }),
  z.object({
    action: z.enum(["cancel", "reschedule"]),
    idempotency_key: id,
    session_id: id.nullable(),
    reason: note,
    new_start: timestamp.nullable(),
    expected: z.record(
      id,
      z.object({
        revision: z.number().int().nonnegative(),
        starts_at: timestamp,
        ends_at: timestamp.nullable(),
      }),
    ),
  }),
]);
export const reviewAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("legacy"),
    booking_id: id,
    decision: z.enum(["approved", "rejected"]),
    cutoff_hours: cutoff,
    refund_percent: percent,
    note,
  }),
  z.object({
    action: z.literal("refund"),
    refund_id: id,
    outcome: z.enum(["succeeded", "failed"]),
    provider_reference: id,
    note,
  }),
]);

export type RefundPolicy = {
  id: string;
  version: number;
  cutoff_hours: number;
  refund_percent: number;
  demo_default: boolean;
};
export type RefundMode = z.infer<typeof refundMode>;
export type RefundOutcome = z.infer<typeof refundOutcome>;
export type ScheduleChange = {
  id: string;
  revision: number;
  action: "cancel" | "reschedule";
  reason: string;
  old_start: string;
  old_end: string | null;
  new_start: string | null;
  new_end: string | null;
};
export type ScheduleDecision = ScheduleChange & {
  decision: "pending" | "accepted" | "declined" | "superseded" | null;
  changed_at: string;
  decided_at: string | null;
};
export type RefundRecord = {
  id: string;
  booking_id: string;
  provider: "demo" | "none";
  amount_minor: number;
  reason: RefundMode;
  state: "processing" | RefundOutcome;
  created_at: string;
  updated_at: string;
  items: { ticket_id: string; amount_minor: number }[];
  history: {
    id: number;
    state: "processing" | RefundOutcome;
    created_at: string;
    detail: string | null;
    provider_reference: string | null;
  }[];
};
export type BookingCare = {
  mode: RefundMode;
  schedule: ScheduleDecision | null;
  effective_start: string | null;
  original_start: string | null;
  terms:
    | ({ refund_percent: number } & Partial<RefundPolicy> & {
          legacy_review?: boolean;
          review_note?: string;
        })
    | null;
  legacy_state: "pending" | "approved" | "rejected" | null;
  legacy_note?: string | null;
  legacy_needed: boolean;
  options: {
    id: string;
    label: string;
    paid_minor: number;
    refund_minor: number;
    eligible: boolean;
    reason: string | null;
  }[];
  refunds: RefundRecord[];
};
export type WaitlistEntry = {
  id: string;
  state: "queued" | "offered" | "accepted" | "declined" | "expired" | "closed";
  deadline: string | null;
  booking_id: string | null;
  event_title: string;
  event_slug: string;
  category_name: string;
  starts_at: string;
  quantity: number;
};
export type SessionOperation = {
  id: string;
  starts_at: string;
  ends_at: string | null;
  revision: number;
  canceled_at: string | null;
  unused: number;
};
export type EventOperations = {
  title: string;
  policy: RefundPolicy;
  server_now: string;
  sessions: SessionOperation[];
  history: (ScheduleChange & {
    session_id: string;
    created_at: string;
    actor_id: string;
  })[];
};
export type Notice = {
  id: string;
  kind: string;
  title: string;
  message: string;
  booking_id: string | null;
  waitlist_id: string | null;
  delivered_at: string;
  read_at: string | null;
};
export type ReviewQueues = {
  refunds: RefundRecord[];
  legacy_reviews: {
    booking_id: string;
    event_title: string;
    requested_at: string;
    confirmed_at: string;
    confirmed_starts_at: string;
    amount_minor: number | null;
  }[];
  notification_failures: {
    id: string;
    kind: string;
    channel: "in_app";
    attempts: number;
    completed_at: string;
    error_code: string | null;
  }[];
};

export function policyTerms(
  policy: Pick<RefundPolicy, "cutoff_hours" | "refund_percent">,
) {
  return `Unused admissions qualify for ${policy.refund_percent}% of the amount paid when canceled at least ${policy.cutoff_hours} hours before the session.`;
}
