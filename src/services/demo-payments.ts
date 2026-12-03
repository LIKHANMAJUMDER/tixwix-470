import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import type { z } from "zod";
import {
  demoCallbackSchema,
  type demoOutcome,
  type PaymentAttempt,
} from "@/lib/checkout";
import { supabaseConfig, supabaseConfigured } from "@/lib/config";
import type { Database } from "@/lib/domain";
import { AppError } from "@/lib/errors";
import { CheckoutRepository } from "@/repositories/checkout";

function demoSettings() {
  const secret = process.env.TIXWIX_DEMO_PAYMENT_SECRET;
  const key = process.env.TIXWIX_PAYMENT_SERVICE_KEY;
  if (
    process.env.TIXWIX_DEMO_PAYMENTS === "true" &&
    secret &&
    Buffer.byteLength(secret) >= 32 &&
    key &&
    supabaseConfigured()
  )
    return { secret, key };
  return null;
}
export function demoPaymentsEnabled() {
  return demoSettings() !== null;
}
export function requireDemoPayments() {
  const settings = demoSettings();
  if (!settings)
    throw new AppError(
      503,
      "Demo payments are unavailable on this deployment.",
      "DEMO_UNAVAILABLE",
    );
  return settings;
}

function sign(body: Buffer, secret: string) {
  return createHmac("sha256", secret).update(body).digest();
}

export async function processDemoCallback(
  body: Buffer,
  signature: string | null,
) {
  const { secret, key } = requireDemoPayments();
  const expected = sign(body, secret);
  if (
    !signature ||
    !/^[0-9a-f]{64}$/i.test(signature) ||
    !timingSafeEqual(Buffer.from(signature, "hex"), expected)
  )
    throw new AppError(
      401,
      "Payment callback signature is invalid.",
      "INVALID_SIGNATURE",
    );

  let event: unknown;
  try {
    event = JSON.parse(body.toString("utf8"));
  } catch {
    throw new AppError(400, "The callback must contain valid JSON.");
  }
  const payload = demoCallbackSchema.parse(event);
  const db = createClient<Database>(supabaseConfig().url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
  return new CheckoutRepository(db).recordPayment(payload);
}

export function simulateDemoPayment(
  attempt: PaymentAttempt,
  outcome: z.infer<typeof demoOutcome>,
) {
  const { secret } = requireDemoPayments();
  // The simulator emits one provider result reference per attempt. It uses the
  // same verification path as the HTTP callback and keeps signing server-side.
  const body = Buffer.from(
    JSON.stringify({
      provider_event_id: attempt.id,
      attempt_id: attempt.id,
      booking_id: attempt.booking_id,
      amount_minor: attempt.amount_minor,
      currency: attempt.currency,
      outcome,
    }),
  );
  return processDemoCallback(body, sign(body, secret).toString("hex"));
}
