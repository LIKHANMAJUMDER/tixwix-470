"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { reconciliationMessages } from "@/lib/checkout";
import { mutate } from "@/lib/client-api";
import { policyTerms } from "@/lib/post-purchase";
import { bdt, dhakaDate } from "@/lib/events";
import type { Reservation } from "@/lib/reservations";

const paymentStatus = {
  pending: "Awaiting demo payment",
  failed: "Demo payment failed",
  expired: "Payment attempt closed",
  succeeded: "Demo payment confirmed",
};

export function CheckoutPanel({
  booking,
  demo,
}: {
  booking: Reservation;
  demo: boolean;
}) {
  const router = useRouter();
  const [acceptedPolicy, setAcceptedPolicy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, refresh] = useTransition();
  const [message, setMessage] = useState("");
  const holdDuration =
    Date.parse(booking.expires_at) - Date.parse(booking.server_now);
  const [remaining, setRemaining] = useState(() =>
    Math.max(0, Math.ceil(holdDuration / 1000)),
  );
  const retry = useRef<{
    version: number;
    policy: string;
    previous: string | null;
    key: string;
  }>(null);
  const path = `/api/reservations/${booking.id}`;
  const payment = booking.payment;
  const policy = booking.refund_policy;
  const activeAttempt = payment?.state === "pending";
  const pending = booking.state === "pending";
  const payable = pending && booking.checkout_open && remaining > 0;
  const locked = busy || refreshing;

  useEffect(() => {
    const reload = () => router.refresh();
    window.addEventListener("focus", reload);
    window.addEventListener("online", reload);
    const timer = pending ? window.setInterval(reload, 5000) : undefined;
    return () => {
      window.removeEventListener("focus", reload);
      window.removeEventListener("online", reload);
      window.clearInterval(timer);
    };
  }, [pending, router]);

  useEffect(() => {
    if (!pending) return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      setRemaining(
        Math.max(
          0,
          Math.ceil((holdDuration - (performance.now() - start)) / 1000),
        ),
      );
    }, 250);
    return () => window.clearInterval(timer);
  }, [holdDuration, pending]);

  useEffect(() => {
    if (pending) return;
    try {
      sessionStorage.removeItem(`checkout:${booking.event_id}`);
    } catch {
      /* Storage may be disabled by browser settings. */
    }
  }, [booking.event_id, pending]);

  async function action(suffix: string, body: unknown) {
    setBusy(true);
    setMessage("");
    try {
      const result = await mutate(path + suffix, body);
      if (result.error) setMessage(result.fields?.code?.[0] ?? result.error);
      if (result.redirect) {
        window.location.assign(result.redirect);
        return;
      }
    } catch {
      setMessage(
        "The request could not be completed. Check the current status and retry.",
      );
    } finally {
      setBusy(false);
      refresh(() => router.refresh());
    }
  }

  function applyPromo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get("code");
    void action("/promo", { code });
  }

  function startPayment() {
    if (!policy || acceptedPolicy !== policy.id) return;
    const previous = payment?.id ?? null;
    if (
      !retry.current ||
      retry.current.version !== booking.quote_version ||
      retry.current.previous !== previous ||
      retry.current.policy !== policy.id
    )
      retry.current = {
        version: booking.quote_version,
        policy: policy.id,
        previous,
        key: crypto.randomUUID(),
      };
    void action("/payment-attempts", {
      idempotency_key: retry.current.key,
      quote_version: booking.quote_version,
      refund_policy_id: policy.id,
    });
  }

  return (
    <>
      <h1 className="page-title">Checkout</h1>
      <p className="mt-3 text-lg font-medium">
        {booking.event_title || "Your reservation"}
      </p>
      <p className="subtle">
        {booking.venue_name} · {dhakaDate(booking.starts_at)} (Asia/Dhaka)
      </p>
      {booking.session_canceled && (
        <p className="mt-2 font-medium">This session has been canceled.</p>
      )}
      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.8fr)]">
        <section className="panel space-y-5" aria-label="Reservation">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">Reservation</h2>
            <span className="rounded-md bg-secondary px-3 py-1 text-sm font-medium">
              Status: {booking.state}
            </span>
          </div>
          <ul className="divide-y">
            {booking.items.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap justify-between gap-2 py-3"
              >
                <div>
                  <p className="font-medium">{item.label}</p>
                  <p className="subtle">
                    {item.seat_id && <>{item.category_name} · </>}
                    {item.quantity} × {bdt(item.unit_price_minor)}
                  </p>
                </div>
                <p>{bdt(item.quantity * item.unit_price_minor)}</p>
              </li>
            ))}
          </ul>
          <p className="subtle">
            Original hold deadline {dhakaDate(booking.expires_at)} (Asia/Dhaka)
          </p>
          {pending && (
            <>
              <p
                role="timer"
                aria-label="Reservation time remaining"
                className="font-medium"
              >
                {Math.floor(remaining / 60)}:
                {String(remaining % 60).padStart(2, "0")} remaining
              </p>
              <Button
                variant="outline"
                disabled={locked}
                onClick={() => void action("/release", {})}
              >
                Release reservation
              </Button>
            </>
          )}
        </section>
        <section className="panel space-y-5" aria-label="Payment">
          <h2 className="text-xl font-semibold">Payment summary</h2>
          <dl className="space-y-2 tabular-nums">
            <div className="flex justify-between gap-3">
              <dt>Subtotal</dt>
              <dd>{bdt(booking.subtotal_minor)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt>
                Discount{" "}
                {booking.promo_code && (
                  <span className="subtle">({booking.promo_code})</span>
                )}
              </dt>
              <dd>
                {booking.discount_minor > 0 ? "−" : ""}
                {bdt(booking.discount_minor)}
              </dd>
            </div>
            <div className="flex justify-between gap-3 border-t pt-3 text-lg font-semibold">
              <dt>Total</dt>
              <dd>{bdt(booking.total_minor)}</dd>
            </div>
          </dl>
          {policy && (
            <div className="space-y-1 text-sm">
              <h3 className="font-medium">
                {policy.demo_default
                  ? "Demo default refund policy"
                  : `Refund policy · Version ${policy.version}`}
              </h3>
              <p>{policyTerms(policy)}</p>
              <p>
                Organizer cancellations and declined reschedules refund unused
                admissions at their full paid amount.
              </p>
            </div>
          )}
          <p className="text-sm font-medium">
            {payment ? paymentStatus[payment.state] : "No payment attempt yet"}
          </p>
          {payable && !activeAttempt && (
            <form onSubmit={applyPromo} className="space-y-2">
              <Label htmlFor="checkout-code">Promo code</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  id="checkout-code"
                  name="code"
                  className="min-w-28 flex-1 uppercase"
                  key={booking.promo_code}
                  defaultValue={booking.promo_code ?? ""}
                  autoCapitalize="characters"
                  autoComplete="off"
                  maxLength={32}
                  required
                  disabled={locked}
                />
                <Button variant="outline" disabled={locked}>
                  Apply
                </Button>
              </div>
              {booking.promo_code && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={locked}
                  onClick={() => void action("/promo", { code: null })}
                >
                  Remove promo
                </Button>
              )}
            </form>
          )}
          {payable && demo && (
            <div className="space-y-3 border-t pt-4">
              <p className="font-medium">Demo payment</p>
              <p className="subtle">
                This test payment uses no real money or card details.
              </p>
              {activeAttempt ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={locked}
                    onClick={() =>
                      void action(`/payment-attempts/${payment.id}/demo`, {
                        outcome: "succeeded",
                      })
                    }
                  >
                    Simulate success
                  </Button>
                  <Button
                    variant="outline"
                    disabled={locked}
                    onClick={() =>
                      void action(`/payment-attempts/${payment.id}/demo`, {
                        outcome: "failed",
                      })
                    }
                  >
                    Simulate failure
                  </Button>
                </div>
              ) : (
                <>
                  {policy && (
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={acceptedPolicy === policy.id}
                        onChange={(event) =>
                          setAcceptedPolicy(
                            event.target.checked ? policy.id : null,
                          )
                        }
                      />
                      <span>I accept the refund policy above.</span>
                    </label>
                  )}
                  <Button
                    disabled={locked || !policy || acceptedPolicy !== policy.id}
                    onClick={startPayment}
                  >
                    {payment?.state === "failed"
                      ? "Retry demo payment"
                      : "Start demo payment"}
                  </Button>
                </>
              )}
            </div>
          )}
          {payable && !demo && (
            <p className="subtle">
              Demo payment is unavailable on this deployment.
            </p>
          )}
          {pending && !payable && (
            <p className="subtle">This reservation is closed for payment.</p>
          )}
          {(booking.state === "expired" || booking.state === "canceled") && (
            <Link className="text-link" href="/events">
              Find available tickets
            </Link>
          )}
          {booking.state === "confirmed" && (
            <Link
              className={buttonVariants()}
              href={`/checkout/${booking.id}/tickets`}
            >
              View and download tickets
            </Link>
          )}
          {booking.reconciliation && (
            <div className="rounded-md border bg-secondary p-3 text-sm">
              <p className="font-semibold">Payment needs review</p>
              <p>
                {reconciliationMessages[booking.reconciliation.reason]} Give
                support this reference.
              </p>
              <p className="mt-2 break-all font-mono text-xs">
                {booking.reconciliation.reference}
              </p>
            </div>
          )}
          <p
            role="status"
            aria-live="polite"
            className={message ? "text-sm text-destructive" : "subtle"}
          >
            {message || (busy ? "Updating checkout…" : "")}
          </p>
        </section>
      </div>
    </>
  );
}
