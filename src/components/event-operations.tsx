"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { usePostPurchaseAction } from "@/components/post-purchase-action";
import { dhakaDate } from "@/lib/events";
import {
  policyTerms,
  type EventOperations as Operations,
} from "@/lib/post-purchase";

export function EventOperations({
  id,
  operations,
}: {
  id: string;
  operations: Operations;
}) {
  const path = `/api/host/events/${id}/operations`;
  const { run, busy, error } = usePostPurchaseAction(path);
  const [action, setAction] = useState<"cancel" | "reschedule">("cancel");
  const [scope, setScope] = useState("");
  const [reason, setReason] = useState("");
  const [start, setStart] = useState("");
  const [confirming, setConfirming] = useState(false);
  const retry = useRef<{ signature: string; key: string }>(null);
  const serverNow = Date.parse(operations.server_now);
  const available = operations.sessions.filter(
    (session) =>
      !session.canceled_at &&
      (Date.parse(session.starts_at) > serverNow ||
        (action === "cancel" &&
          session.ends_at &&
          Date.parse(session.ends_at) > serverNow)),
  );
  const affected = available.filter(
    (session) => !scope || scope === session.id,
  );
  const newStart = start ? `${start}:00+06:00` : null;
  const shift =
    newStart && affected[0]
      ? Date.parse(newStart) - Date.parse(affected[0].starts_at)
      : 0;

  function submitChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirming) {
      setConfirming(true);
      return;
    }
    const expected = Object.fromEntries(
      affected.map(({ id, revision, starts_at, ends_at }) => [
        id,
        { revision, starts_at, ends_at },
      ]),
    );
    const data = {
      action,
      session_id: scope || null,
      reason,
      new_start: action === "reschedule" ? newStart : null,
      expected,
    };
    const signature = JSON.stringify(data);
    if (retry.current?.signature !== signature)
      retry.current = { signature, key: crypto.randomUUID() };
    void run({ ...data, idempotency_key: retry.current.key }, () => {
      setConfirming(false);
      setReason("");
      setStart("");
      retry.current = null;
    });
  }

  return (
    <div className="mt-6 space-y-6">
      <form className="panel space-y-4" onSubmit={submitChange}>
        <h2 className="text-xl font-semibold">Cancel or reschedule</h2>
        <fieldset
          className="grid gap-3 sm:grid-cols-2"
          disabled={confirming || busy}
        >
          <label className="grid gap-1">
            Action
            <select
              value={action}
              onChange={(event) => {
                setAction(
                  event.target.value === "reschedule" ? "reschedule" : "cancel",
                );
                setScope("");
              }}
              className="rounded-md border bg-background p-2"
            >
              <option value="cancel">Cancel</option>
              <option value="reschedule">Reschedule</option>
            </select>
          </label>
          <label className="grid gap-1">
            Scope (Asia/Dhaka)
            <select
              value={scope}
              onChange={(event) => setScope(event.target.value)}
              className="rounded-md border bg-background p-2"
            >
              <option value="">All eligible sessions</option>
              {available.map((s) => (
                <option key={s.id} value={s.id}>
                  {dhakaDate(s.starts_at)}
                </option>
              ))}
            </select>
          </label>
          {action === "reschedule" && (
            <label className="grid gap-1 sm:col-span-2">
              {scope
                ? "New start (Asia/Dhaka)"
                : "New start for earliest session (Asia/Dhaka)"}
              <Input
                type="datetime-local"
                value={start}
                onChange={(event) => setStart(event.target.value)}
                required
              />
            </label>
          )}
          <label className="grid gap-1 sm:col-span-2">
            Reason shown to affected customers
            <Textarea
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
        </fieldset>
        <div className="space-y-2">
          <h3 className="font-medium">Affected sessions</h3>
          {affected.length ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {affected.map((s) => (
                <li key={s.id}>
                  {dhakaDate(s.starts_at)}
                  {s.ends_at && <> to {dhakaDate(s.ends_at)}</>}
                  {action === "reschedule" &&
                    Number.isFinite(shift) &&
                    newStart && (
                      <>
                        {" → "}
                        {dhakaDate(
                          new Date(
                            Date.parse(s.starts_at) + shift,
                          ).toISOString(),
                        )}
                        {s.ends_at && (
                          <>
                            {" "}
                            to{" "}
                            {dhakaDate(
                              new Date(
                                Date.parse(s.ends_at) + shift,
                              ).toISOString(),
                            )}
                          </>
                        )}
                      </>
                    )}{" "}
                  (Asia/Dhaka) · {s.unused} unused admissions
                </li>
              ))}
            </ul>
          ) : (
            <p>No sessions are eligible for this action.</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            variant={
              confirming && action === "cancel" ? "destructive" : "default"
            }
            disabled={
              busy ||
              !affected.length ||
              !reason.trim() ||
              (action === "reschedule" &&
                !Number.isFinite(Date.parse(newStart ?? "")))
            }
          >
            {confirming
              ? action === "cancel"
                ? "Confirm cancellation"
                : "Confirm reschedule"
              : "Review change"}
          </Button>
          {confirming && (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Go back
            </Button>
          )}
        </div>
      </form>
      <form
        className="panel space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          void run({
            action: "policy",
            expected_policy: operations.policy.id,
            cutoff_hours: Number(data.get("cutoff")),
            refund_percent: Number(data.get("percent")),
          });
        }}
        key={operations.policy.id}
      >
        <h2 className="text-xl font-semibold">
          Refund policy for future purchases
        </h2>
        <p className="text-sm">
          {operations.policy.demo_default
            ? "Demo default. "
            : `Version ${operations.policy.version}. `}
          {policyTerms(operations.policy)}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1">
            Cutoff before start (hours)
            <Input
              type="number"
              name="cutoff"
              required
              min={0}
              max={8760}
              defaultValue={operations.policy.cutoff_hours}
            />
          </label>
          <label className="grid gap-1">
            Refund of net payment (%)
            <Input
              type="number"
              name="percent"
              required
              min={0}
              max={100}
              defaultValue={operations.policy.refund_percent}
            />
          </label>
        </div>
        <Button type="submit" variant="outline" disabled={busy}>
          Save new policy version
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {operations.history.length > 0 && (
        <section className="panel space-y-4">
          <h2 className="text-xl font-semibold">Schedule history</h2>
          {operations.history.map((change) => (
            <div key={change.id} className="border-b pb-3 text-sm">
              <p className="font-medium">
                {change.action === "cancel" ? "Canceled" : "Rescheduled"} ·{" "}
                {dhakaDate(change.created_at)} (Asia/Dhaka)
              </p>
              <p>
                {dhakaDate(change.old_start)}
                {change.new_start && ` → ${dhakaDate(change.new_start)}`} ·{" "}
                {change.reason}
              </p>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
