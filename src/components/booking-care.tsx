"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { usePostPurchaseAction } from "@/components/post-purchase-action";
import { bdt, dhakaDate } from "@/lib/events";
import { policyTerms, type BookingCare as Care } from "@/lib/post-purchase";

const reasons = {
  voluntary: "Customer cancellation",
  organizer_cancel: "Organizer cancellation",
  declined_reschedule: "Declined reschedule",
};

export function BookingCare({
  id,
  care,
  demo,
}: {
  id: string;
  care: Care;
  demo: boolean;
}) {
  const { run, busy, error } = usePostPurchaseAction(
    `/api/reservations/${id}/care`,
  );
  const [picked, setPicked] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const retry = useRef<{ signature: string; key: string }>(null);
  const pendingChoice = care.schedule?.decision === "pending";
  const pickedOptions = care.options.filter(
    (option) =>
      option.eligible && (pendingChoice || picked.includes(option.id)),
  );
  const amount = pickedOptions.reduce(
    (sum, option) => sum + option.refund_minor,
    0,
  );

  function refund() {
    const input = {
      action: "refund",
      mode: care.mode,
      change_id: care.schedule?.id ?? null,
      ticket_ids: pickedOptions.map((option) => option.id),
      amount_minor: amount,
    };
    const signature = JSON.stringify(input);
    if (retry.current?.signature !== signature)
      retry.current = { signature, key: crypto.randomUUID() };
    void run({ ...input, idempotency_key: retry.current.key }, () => {
      setConfirming(false);
      setPicked([]);
      retry.current = null;
    });
  }

  return (
    <section className="panel mt-6 space-y-4" aria-labelledby="booking-options">
      <h2 id="booking-options" className="text-xl font-semibold">
        Changes and refunds
      </h2>
      {care.schedule && (
        <div className="space-y-1 rounded-md border bg-secondary p-3">
          <h3 className="font-semibold">
            {care.schedule.action === "cancel"
              ? "Session canceled"
              : "Session rescheduled"}
          </h3>
          <p>{care.schedule.reason}</p>
          <p className="text-sm">
            Original schedule {dhakaDate(care.schedule.old_start)} (Asia/Dhaka)
          </p>
          {care.schedule.new_start && (
            <p className="text-sm">
              Revised schedule {dhakaDate(care.schedule.new_start)} (Asia/Dhaka)
            </p>
          )}
          {care.schedule.decision && (
            <p className="text-sm capitalize">
              Decision {care.schedule.decision}
            </p>
          )}
          {pendingChoice && (
            <Button
              className="mt-2"
              variant="outline"
              disabled={busy}
              onClick={() =>
                run({ action: "accept", change_id: care.schedule?.id })
              }
            >
              Accept revised session
            </Button>
          )}
        </div>
      )}
      {care.mode === "voluntary" && care.terms?.cutoff_hours !== undefined && (
        <p className="text-sm">
          {care.terms.demo_default ? "Demo default refund policy. " : ""}
          {policyTerms({
            cutoff_hours: care.terms.cutoff_hours,
            refund_percent: care.terms.refund_percent,
          })}
          {care.terms.review_note && <> {care.terms.review_note}</>}
        </p>
      )}
      {care.mode !== "voluntary" && (
        <p className="text-sm">
          Unused admissions qualify for the full amount paid.
        </p>
      )}
      {care.mode === "voluntary" &&
        care.legacy_needed &&
        care.legacy_state !== "approved" && (
          <div className="space-y-2">
            <p className="text-sm">
              This booking predates refund policy snapshots.{" "}
              {care.legacy_state
                ? `Review ${care.legacy_state}.`
                : "Request a policy review to establish its terms."}
            </p>
            {care.legacy_note && <p className="text-sm">{care.legacy_note}</p>}
            {!care.legacy_state && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => run({ action: "legacy_review" })}
              >
                Request policy review
              </Button>
            )}
          </div>
        )}
      <fieldset disabled={busy || confirming} className="space-y-2">
        <legend className="mb-2 font-medium">
          {pendingChoice
            ? "Admissions included when declining"
            : "Select admissions to cancel"}
        </legend>
        {care.options.map((option) => (
          <label
            key={option.id}
            className="flex items-start gap-3 rounded-md border p-3 text-sm"
          >
            <input
              type="checkbox"
              className="mt-1"
              disabled={!option.eligible || pendingChoice}
              checked={
                option.eligible && (pendingChoice || picked.includes(option.id))
              }
              onChange={(event) => {
                const checked = event.target.checked;
                setPicked((previous) =>
                  checked
                    ? [...previous, option.id]
                    : previous.filter((id) => id !== option.id),
                );
              }}
            />
            <span>
              <span className="font-medium">{option.label}</span>
              <br />
              {option.eligible
                ? `${bdt(option.refund_minor)} refund`
                : option.reason}
            </span>
          </label>
        ))}
      </fieldset>
      {pickedOptions.length > 0 && (
        <div className="space-y-2">
          <p className="font-medium">
            {reasons[care.mode]} · {pickedOptions.length} selected ·{" "}
            {bdt(amount)} refund
          </p>
          {confirming ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="destructive" disabled={busy} onClick={refund}>
                {pendingChoice
                  ? "Confirm decline and refund"
                  : "Confirm cancellation"}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setConfirming(false)}
              >
                Go back
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => setConfirming(true)}
            >
              {pendingChoice
                ? "Decline and review refund"
                : "Review cancellation"}
            </Button>
          )}
        </div>
      )}
      {care.refunds.length > 0 && (
        <div className="space-y-2">
          <h3 className="font-semibold">Refund history</h3>
          {care.refunds.map((refund) => (
            <article
              key={refund.id}
              className="space-y-2 rounded-md border p-3 text-sm"
            >
              <p className="font-medium capitalize">
                {refund.state} · {bdt(refund.amount_minor)} ·{" "}
                {refund.items.length} admissions
              </p>
              <p>
                {reasons[refund.reason]} · {dhakaDate(refund.created_at)}{" "}
                (Asia/Dhaka)
              </p>
              {refund.history.map((entry) => (
                <p key={entry.id} className="subtle break-all">
                  {entry.state} · {dhakaDate(entry.created_at)}
                  {entry.provider_reference && ` · ${entry.provider_reference}`}
                  {entry.detail && ` · ${entry.detail}`}
                </p>
              ))}
              {demo &&
                refund.state === "processing" &&
                refund.provider === "demo" && (
                  <div className="flex flex-wrap gap-2">
                    {(["succeeded", "failed", "uncertain"] as const).map(
                      (outcome) => (
                        <Button
                          key={outcome}
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            run({
                              action: "demo",
                              refund_id: refund.id,
                              outcome,
                            })
                          }
                        >
                          Simulate{" "}
                          {outcome === "succeeded"
                            ? "success"
                            : outcome === "failed"
                              ? "failure"
                              : "uncertainty"}
                        </Button>
                      ),
                    )}
                  </div>
                )}
            </article>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
