"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { usePostPurchaseAction } from "@/components/post-purchase-action";
import { bdt, dhakaDate } from "@/lib/events";
import type { RefundRecord, ReviewQueues } from "@/lib/post-purchase";

export function OverallRefundReview({ refund }: { refund: RefundRecord }) {
  const { run, busy, error } = usePostPurchaseAction(
    "/api/admin/post-purchase",
  );
  return (
    <form
      className="panel space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        void run({
          action: "refund",
          refund_id: refund.id,
          outcome: values.get("outcome"),
          note: values.get("note"),
          provider_reference: values.get("reference"),
        });
      }}
    >
      <h3 className="font-semibold capitalize">
        {refund.state} · {bdt(refund.amount_minor)}
      </h3>
      <p className="subtle break-all">
        Booking {refund.booking_id} · Refund {refund.id}
      </p>
      {refund.history.map((item) => (
        <p key={item.id} className="subtle break-all">
          {item.state} · {dhakaDate(item.created_at)}
          {item.provider_reference && ` · ${item.provider_reference}`}
        </p>
      ))}
      <label className="grid gap-1">
        Verified provider outcome
        <select
          name="outcome"
          required
          className="rounded-md border bg-background p-2"
        >
          <option value="">Choose outcome</option>
          <option value="succeeded">Succeeded</option>
          <option value="failed">Failed</option>
        </select>
      </label>
      <label className="grid gap-1">
        Final provider reference (UUID)
        <Input name="reference" required />
      </label>
      <label className="grid gap-1">
        Review note
        <Textarea name="note" required maxLength={1000} />
      </label>
      <Button type="submit" disabled={busy}>
        Record reconciliation
      </Button>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

export function LegacyPolicyReview({
  review,
}: {
  review: ReviewQueues["legacy_reviews"][number];
}) {
  const { run, busy, error } = usePostPurchaseAction(
    "/api/admin/post-purchase",
  );
  return (
    <form
      className="panel space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        void run({
          action: "legacy",
          booking_id: review.booking_id,
          decision: values.get("decision"),
          cutoff_hours: Number(values.get("cutoff")),
          refund_percent: Number(values.get("percent")),
          note: values.get("note"),
        });
      }}
    >
      <h3 className="font-semibold">{review.event_title}</h3>
      <p className="subtle break-all">
        Booking {review.booking_id} · {bdt(review.amount_minor)}
      </p>
      <p className="subtle">
        Purchased {dhakaDate(review.confirmed_at)} · Original session{" "}
        {dhakaDate(review.confirmed_starts_at)} (Asia/Dhaka)
      </p>
      <label className="grid gap-1">
        Decision
        <select
          name="decision"
          required
          className="rounded-md border bg-background p-2"
        >
          <option value="">Choose decision</option>
          <option value="approved">Approve reviewed policy</option>
          <option value="rejected">Reject review</option>
        </select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">
          Applicable cutoff (hours)
          <Input
            name="cutoff"
            type="number"
            min={0}
            max={8760}
            required
            defaultValue={24}
          />
        </label>
        <label className="grid gap-1">
          Applicable refund (%)
          <Input
            name="percent"
            type="number"
            min={0}
            max={100}
            required
            defaultValue={100}
          />
        </label>
      </div>
      <label className="grid gap-1">
        Basis for decision
        <Textarea name="note" required maxLength={1000} />
      </label>
      <Button type="submit" disabled={busy}>
        Record policy review
      </Button>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
