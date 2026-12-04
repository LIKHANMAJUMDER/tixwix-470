import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import type { Database } from "@/lib/domain";
import type {
  admissionSchema,
  demoCallbackSchema,
  savePromoSchema,
} from "@/lib/checkout";
import { AppError } from "@/lib/errors";

export function checkoutResult<T>({
  data,
  error,
}: {
  data: T | null;
  error: { code: string; message: string } | null;
}): T {
  if (error?.code === "42501")
    throw new AppError(
      403,
      "You do not have access to this action.",
      "FORBIDDEN",
    );
  if (error?.code === "P0002")
    throw new AppError(404, "This resource is unavailable.", "NOT_FOUND");
  if (error?.code === "PT409")
    throw new AppError(409, error.message, "CONFLICT");
  if (error?.code === "PT422")
    throw new AppError(422, error.message, "PROMO_INELIGIBLE");
  if (
    error &&
    ["22007", "22008", "22003", "22023", "22P02", "23502", "23514"].includes(
      error.code,
    )
  )
    throw new AppError(
      422,
      "Check the values and try again.",
      "VALIDATION_ERROR",
    );
  if (error || data === null)
    throw new AppError(
      503,
      "Checkout services are temporarily unavailable. Try again.",
      "DATABASE_UNAVAILABLE",
    );
  return data;
}

export class CheckoutRepository {
  constructor(readonly db: SupabaseClient<Database>) {}

  async applyPromo(booking: string, code: string | null) {
    return checkoutResult(
      await this.db.rpc("apply_checkout_promo", {
        p_id: booking,
        p_code: code,
      }),
    );
  }
  async startPayment(
    booking: string,
    key: string,
    quoteVersion: number,
    policy: string,
  ) {
    return checkoutResult(
      await this.db.rpc("begin_demo_payment", {
        p_id: booking,
        p_key: key,
        p_quote_version: quoteVersion,
        p_policy: policy,
      }),
    );
  }
  async playablePayment(booking: string, attempt: string) {
    return checkoutResult(
      await this.db.rpc("playable_demo_payment", {
        p_booking: booking,
        p_attempt: attempt,
      }),
    );
  }
  async recordPayment(event: z.infer<typeof demoCallbackSchema>) {
    return checkoutResult(
      await this.db.rpc("record_demo_callback", {
        p_provider_event: event.provider_event_id,
        p_attempt: event.attempt_id,
        p_booking: event.booking_id,
        p_amount: event.amount_minor,
        p_currency: event.currency,
        p_outcome: event.outcome,
      }),
    );
  }
  async campaigns(event: string) {
    return checkoutResult(await this.db.rpc("list_promos", { p_event: event }));
  }
  async saveCampaign(event: string, input: z.infer<typeof savePromoSchema>) {
    return checkoutResult(
      await this.db.rpc("save_promo", {
        p_event: event,
        p_id: input.id,
        p_version: input.version,
        p_data: input.campaign,
      }),
    );
  }
  async bookingTickets(booking: string) {
    return checkoutResult(
      await this.db.rpc("booking_tickets", { p_booking: booking }),
    );
  }
  async ticket(id: string) {
    return checkoutResult(await this.db.rpc("owned_ticket", { p_ticket: id }));
  }
  async confirmedBookings(page: number) {
    return checkoutResult(
      await this.db.rpc("confirmed_bookings", { p_page: page }),
    );
  }
  async admissionEvents() {
    return checkoutResult(await this.db.rpc("admission_events"));
  }
  async checkIn(input: z.infer<typeof admissionSchema>) {
    return checkoutResult(
      await this.db.rpc("check_in_ticket", {
        p_event: input.event_id,
        p_session: input.session_id,
        p_code: input.code,
      }),
    );
  }
  async reconciliation(page: number) {
    return checkoutResult(
      await this.db.rpc("reconciliation_queue", { p_page: page }),
    );
  }
}
