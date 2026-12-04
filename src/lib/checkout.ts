import { z } from "zod";

export const idSchema = z.string().uuid();
export const pageSchema = z.coerce.number().int().min(1).max(1000).default(1);
export const pageSize = 25;
const minorAmount = z.number().int().min(0).max(20_000_000_000);
const version = z.number().int().positive().max(2_147_483_647);
const promoCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9_-]{2,31}$/);
export const checkoutPromoSchema = z.object({ code: promoCode.nullable() });

export const promoCampaignSchema = z
  .object({
    code: promoCode,
    kind: z.enum(["fixed", "percent"]),
    value: minorAmount.min(1),
    starts_at: z.iso.datetime({ offset: true }),
    ends_at: z.iso.datetime({ offset: true }),
    minimum_subtotal_minor: minorAmount,
    usage_limit: version.nullable(),
    per_customer_limit: version.nullable(),
    enabled: z.boolean(),
  })
  .superRefine((campaign, context) => {
    if (campaign.kind === "percent" && campaign.value > 100)
      context.addIssue({
        code: "custom",
        path: ["value"],
        message: "Enter a whole percentage from 1 to 100.",
      });
    if (Date.parse(campaign.starts_at) >= Date.parse(campaign.ends_at))
      context.addIssue({
        code: "custom",
        path: ["ends_at"],
        message: "End time must follow start time.",
      });
  });

export const savePromoSchema = z
  .object({
    id: idSchema.nullable(),
    version: version.nullable(),
    campaign: promoCampaignSchema,
  })
  .refine(({ id, version }) => (id === null) === (version === null), {
    path: ["version"],
    message: "Provide the current campaign version to edit it.",
  });

export const startPaymentSchema = z.object({
  idempotency_key: idSchema,
  quote_version: version,
  refund_policy_id: idSchema,
});
export const demoOutcome = z.enum(["succeeded", "failed"]);
export const demoCallbackSchema = z.strictObject({
  provider_event_id: idSchema,
  attempt_id: idSchema,
  booking_id: idSchema,
  amount_minor: minorAmount,
  currency: z.string().regex(/^[A-Z]{3}$/),
  outcome: demoOutcome,
});

export const admissionSchema = z.object({
  event_id: idSchema,
  session_id: idSchema,
  code: z.string().trim().min(1).max(128),
});

export type PromoCampaign = z.infer<typeof promoCampaignSchema> & {
  id: string;
  event_id: string;
  version: number;
};
export type PaymentAttempt = {
  id: string;
  booking_id: string;
  quote_version: number;
  provider: "demo";
  state: "pending" | "failed" | "expired" | "succeeded";
  subtotal_minor: number;
  discount_minor: number;
  amount_minor: number;
  promo_code: string | null;
  currency: "BDT";
  expires_at: string;
  created_at: string;
};

export const reconciliationMessages = {
  amount_mismatch: "The reported amount differs from the checkout total.",
  currency_mismatch:
    "The reported currency differs from the checkout currency.",
  hold_expired: "The payment arrived after the reservation expired.",
  hold_released: "The payment arrived after the reservation was released.",
  session_unavailable: "The session was unavailable when the payment arrived.",
  already_paid: "An additional successful payment arrived for this booking.",
  attempt_closed: "The payment arrived after this attempt closed.",
};
export type Reconciliation = {
  reference: string;
  reason: keyof typeof reconciliationMessages;
  received_at: string;
};
export type PaymentReceipt = Omit<Reconciliation, "reason"> & {
  reason: Reconciliation["reason"] | null;
  result: "confirmed" | "failed" | "ignored" | "reconciliation";
};
export type ReconciliationEntry = Reconciliation & {
  booking_id: string;
  booking_state: "pending" | "confirmed" | "expired" | "canceled";
  event_title: string;
  attempt_id: string;
  outcome: z.infer<typeof demoOutcome>;
  amount_minor: number;
  currency: string;
  expected_amount_minor: number;
  expected_currency: "BDT";
};

export type Ticket = {
  id: string;
  booking_id: string;
  session_id: string;
  event_title: string;
  venue_name: string;
  starts_at: string;
  category_name: string;
  label: string;
  is_numbered: boolean;
  admission_number: number;
  code: string;
  status: "valid" | "canceled" | "refund_pending" | "schedule_hold";
  checked_in_at: string | null;
};

export type ConfirmedBooking = {
  id: string;
  event_title: string;
  venue_name: string;
  starts_at: string;
  confirmed_at: string;
};

export type AdmissionEvent = {
  id: string;
  title: string;
  sessions: { id: string; starts_at: string }[];
};
export type CheckInResult =
  | { status: "accepted" | "already_checked_in"; checked_in_at: string }
  | { status: "invalid" | "wrong_session" };

export const ticketCode = (code: string) =>
  code.match(/.{1,4}/g)?.join("-") ?? code;
export const admissionLabel = (ticket: Ticket) =>
  ticket.is_numbered
    ? ticket.label
    : `${ticket.category_name} · Admission ${ticket.admission_number}`;
