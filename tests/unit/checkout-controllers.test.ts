import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  customerRpc: vi.fn(),
  serviceRpc: vi.fn(),
  client: vi.fn(),
}));
vi.mock("@/services/context", () => ({ requestContext: mocks.context }));
vi.mock("@supabase/supabase-js", () => ({ createClient: mocks.client }));

import {
  demoCallback,
  simulatePayment,
  startPayment,
  ticketDownload,
} from "@/controllers/checkout";
import {
  refundProviderCallback,
  updateBookingCare,
} from "@/controllers/post-purchase";
import type { Ticket } from "@/lib/checkout";

const origin = "https://tixwix.example";
const secret = "a-test-demo-signing-secret-with-more-than-32-bytes";
const booking = "11111111-1111-4111-8111-111111111111";
const attempt = "22222222-2222-4222-8222-222222222222";
const payload = {
  provider_event_id: "33333333-3333-4333-8333-333333333333",
  booking_id: booking,
  attempt_id: attempt,
  amount_minor: 0,
  currency: "BDT",
  outcome: "succeeded",
};
const receipt = {
  reference: payload.provider_event_id,
  result: "confirmed",
  reason: null,
  received_at: "2026-12-03T00:00:00Z",
};
const callbackBody = JSON.stringify(payload);
const signature = (raw: string) =>
  createHmac("sha256", secret).update(raw).digest("hex");
function callback(raw: string, signed = signature(raw)) {
  return demoCallback(
    new Request(`${origin}/api/payments/demo/callback`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tixwix-demo-signature": signed,
      },
      body: raw,
    }),
  );
}
function mutation(data: unknown, requestOrigin = origin) {
  return new Request(`${origin}/api/reservations/${booking}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: requestOrigin },
    body: JSON.stringify(data),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_URL", origin);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "fake-publishable");
  vi.stubEnv("TIXWIX_DEMO_PAYMENTS", "true");
  vi.stubEnv("TIXWIX_DEMO_PAYMENT_SECRET", secret);
  vi.stubEnv("TIXWIX_PAYMENT_SERVICE_KEY", "fake-service-key");
  mocks.client.mockReturnValue({ rpc: mocks.serviceRpc });
  mocks.serviceRpc.mockResolvedValue({ data: receipt, error: null });
  mocks.context.mockResolvedValue({
    viewer: { id: "customer", roles: ["customer"] },
    db: { rpc: mocks.customerRpc },
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("checkout HTTP workflows (mocked Supabase RPCs)", () => {
  it("accepts only refund-domain signatures for the exact refund callback bytes", async () => {
    const raw =
      "\n" +
      JSON.stringify({
        provider_reference: payload.provider_event_id,
        refund_id: attempt,
        amount_minor: 23333,
        currency: "BDT",
        outcome: "uncertain",
      });
    const send = (body: string, signed: string) =>
      refundProviderCallback(
        new Request(`${origin}/api/refunds/demo/callback`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tixwix-demo-refund-signature": signed,
          },
          body,
        }),
      );
    const signed = signature("tixwix.refund:" + raw);
    expect((await send(raw, signature(raw))).status).toBe(401);
    expect((await send(raw + "\n", signed)).status).toBe(401);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
    expect((await send(raw, signed)).status).toBe(200);
    expect(mocks.serviceRpc).toHaveBeenCalledWith("record_refund_callback", {
      p_reference: payload.provider_event_id,
      p_refund: attempt,
      p_amount: 23333,
      p_currency: "BDT",
      p_outcome: "uncertain",
    });
  });

  it("passes only the validated refund selection to the owner-scoped RPC", async () => {
    const selected = {
      action: "refund",
      idempotency_key: attempt,
      ticket_ids: [attempt],
      mode: "voluntary",
      amount_minor: 23333,
      change_id: null,
      customer_id: "forged-owner",
    };
    expect(
      (
        await updateBookingCare(
          mutation(selected, "https://foreign.example"),
          booking,
        )
      ).status,
    ).toBe(403);
    expect(mocks.customerRpc).not.toHaveBeenCalled();
    mocks.customerRpc.mockResolvedValueOnce({
      data: { id: attempt },
      error: null,
    });
    expect((await updateBookingCare(mutation(selected), booking)).status).toBe(
      200,
    );
    expect(mocks.customerRpc).toHaveBeenCalledWith("request_refund", {
      p_booking: booking,
      p_key: attempt,
      p_tickets: [attempt],
      p_mode: "voluntary",
      p_amount: 23333,
      p_change: null,
    });
  });

  it("verifies the exact signed bytes before calling the service-only RPC, including a zero BDT total", async () => {
    const raw = " \n" + callbackBody + "\n";
    const response = await callback(raw);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ receipt });
    expect(mocks.client).toHaveBeenCalledWith(
      "https://test.supabase.co",
      "fake-service-key",
      expect.anything(),
    );
    expect(mocks.serviceRpc).toHaveBeenCalledWith("record_demo_callback", {
      p_provider_event: payload.provider_event_id,
      p_booking: booking,
      p_attempt: attempt,
      p_amount: 0,
      p_currency: "BDT",
      p_outcome: "succeeded",
    });
  });

  it("rejects a forged or missing signature, altered body, and signed invalid fields before any DB call", async () => {
    expect((await callback(callbackBody, "")).status).toBe(401);
    expect((await callback(callbackBody, "0".repeat(64))).status).toBe(401);
    expect(
      (await callback(callbackBody + " ", signature(callbackBody))).status,
    ).toBe(401);
    expect(
      (await callback(JSON.stringify({ ...payload, amount_minor: 0.5 })))
        .status,
    ).toBe(422);
    expect(
      (await callback(JSON.stringify({ ...payload, outcome: "pending" })))
        .status,
    ).toBe(422);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it("requires an enabled deployment and rejects cross-origin customer payment mutations", async () => {
    vi.stubEnv("TIXWIX_DEMO_PAYMENTS", "false");
    expect((await callback(callbackBody)).status).toBe(503);
    expect(
      (
        await startPayment(
          mutation({
            idempotency_key: attempt,
            quote_version: 1,
            refund_policy_id: attempt,
          }),
          booking,
        )
      ).status,
    ).toBe(503);
    expect(
      (
        await simulatePayment(
          mutation({ outcome: "succeeded" }, "https://foreign.example"),
          booking,
          attempt,
        )
      ).status,
    ).toBe(403);
    expect(mocks.customerRpc).not.toHaveBeenCalled();
    expect(mocks.serviceRpc).not.toHaveBeenCalled();
  });

  it("lets only the owned playable attempt supply the simulated amount and reference", async () => {
    mocks.customerRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002" },
    });
    expect(
      (
        await simulatePayment(
          mutation({ outcome: "succeeded" }),
          booking,
          attempt,
        )
      ).status,
    ).toBe(404);
    expect(mocks.serviceRpc).not.toHaveBeenCalled();

    mocks.customerRpc.mockResolvedValueOnce({
      data: {
        id: attempt,
        booking_id: booking,
        currency: "BDT",
        amount_minor: 2430,
      },
      error: null,
    });
    const response = await simulatePayment(
      mutation({ outcome: "failed", amount_minor: 1 }),
      booking,
      attempt,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).redirect).toBe(`/checkout/${booking}`);
    expect(mocks.customerRpc).toHaveBeenCalledWith("playable_demo_payment", {
      p_booking: booking,
      p_attempt: attempt,
    });
    expect(mocks.serviceRpc).toHaveBeenCalledWith(
      "record_demo_callback",
      expect.objectContaining({
        p_amount: 2430,
        p_outcome: "failed",
        p_provider_event: attempt,
      }),
    );
  });

  it("downloads the owner's self-contained QR ticket with private headers and escaped event text", async () => {
    const ticket: Ticket = {
      id: attempt,
      booking_id: booking,
      session_id: payload.provider_event_id,
      event_title: "Dhaka <Live>",
      venue_name: "Hall & Stage",
      starts_at: "2026-12-15T01:00:00Z",
      category_name: "GA",
      label: "GA",
      is_numbered: false,
      admission_number: 3,
      code: "1234567890ABCDEF1234567890ABCDEF",
      status: "valid",
      checked_in_at: null,
    };
    const request = new Request(`${origin}/api/tickets/${attempt}/download`);
    mocks.customerRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002" },
    });
    expect((await ticketDownload(request, attempt)).status).toBe(404);
    mocks.customerRpc.mockResolvedValueOnce({ data: ticket, error: null });
    const response = await ticketDownload(request, attempt);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-security-policy")).toContain(
      "sandbox",
    );
    const html = await response.text();
    expect(html).toContain("Dhaka &lt;Live&gt;");
    expect(html).toContain("Hall &amp; Stage");
    expect(html).toContain("07:00 (Asia/Dhaka)");
    expect(html).toContain("1234-5678-90AB-CDEF-1234-5678-90AB-CDEF");
    expect(html).toMatch(/data:image\/png;base64,/);
  });
});
