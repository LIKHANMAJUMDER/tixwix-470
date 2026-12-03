"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { Field } from "@/components/field";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { promoCampaignSchema, type PromoCampaign } from "@/lib/checkout";
import { mutate } from "@/lib/client-api";
import { bdt, dhakaDate, dhakaInput } from "@/lib/events";

function toMinor(value: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return NaN;
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function CampaignForm({
  eventId,
  campaign,
}: {
  eventId: string;
  campaign?: PromoCampaign;
}) {
  const router = useRouter();
  const [kind, setKind] = useState(campaign?.kind ?? "fixed");
  const [busy, setBusy] = useState(false);
  const [refreshing, refresh] = useTransition();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const locked = busy || refreshing;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    const limit = (name: string) => (field(name) ? Number(field(name)) : null);
    const proposed = promoCampaignSchema.safeParse({
      code: field("code"),
      kind,
      value:
        kind === "fixed" ? toMinor(field("value")) : Number(field("value")),
      starts_at: `${field("starts_at")}:00+06:00`,
      ends_at: `${field("ends_at")}:00+06:00`,
      minimum_subtotal_minor: toMinor(field("minimum_subtotal")),
      usage_limit: limit("usage_limit"),
      per_customer_limit: limit("per_customer_limit"),
      enabled: data.has("enabled"),
    });
    setMessage("");
    setError("");
    if (!proposed.success) {
      setError("Check the campaign code, discount, dates and limits.");
      return;
    }
    setBusy(true);
    try {
      const result = await mutate(`/api/manage/events/${eventId}/promos`, {
        id: campaign?.id ?? null,
        version: campaign?.version ?? null,
        campaign: proposed.data,
      });
      if (result.error) {
        setError(result.error);
        return;
      }
      if (!campaign) {
        form.reset();
        setKind("fixed");
      }
      setMessage(`Saved ${proposed.data.code}.`);
      refresh(() => router.refresh());
    } catch {
      setError("Could not save the campaign. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2 className="text-xl font-semibold">
        {campaign ? `Edit ${campaign.code}` : "Create a campaign"}
      </h2>
      <form className="mt-5 space-y-4" onSubmit={submit}>
        <fieldset className="grid gap-4 sm:grid-cols-2" disabled={locked}>
          <Field
            name="code"
            label="Promo code"
            defaultValue={campaign?.code}
            autoComplete="off"
            autoCapitalize="characters"
            minLength={3}
            maxLength={32}
            required
            hint="Use letters, digits, hyphens or underscores."
          />
          <label className="space-y-2 text-sm font-medium">
            Discount type
            <select
              className="block h-11 w-full rounded-md border bg-white px-3"
              value={kind}
              onChange={(event) =>
                setKind(event.target.value === "percent" ? "percent" : "fixed")
              }
            >
              <option value="fixed">Fixed BDT amount</option>
              <option value="percent">Percentage</option>
            </select>
          </label>
          <Field
            name="value"
            label={kind === "fixed" ? "Discount (BDT)" : "Discount (%)"}
            type="number"
            min={kind === "fixed" ? "0.01" : 1}
            step={kind === "fixed" ? "0.01" : 1}
            max={kind === "percent" ? 100 : 200000000}
            defaultValue={
              campaign
                ? campaign.value / (campaign.kind === "fixed" ? 100 : 1)
                : undefined
            }
            required
          />
          <Field
            name="minimum_subtotal"
            label="Minimum subtotal (BDT)"
            type="number"
            min={0}
            max={200000000}
            step="0.01"
            defaultValue={(campaign?.minimum_subtotal_minor ?? 0) / 100}
            required
          />
          <Field
            name="starts_at"
            label="Starts (Asia/Dhaka)"
            type="datetime-local"
            defaultValue={dhakaInput(campaign?.starts_at)}
            required
          />
          <Field
            name="ends_at"
            label="Ends (Asia/Dhaka)"
            type="datetime-local"
            defaultValue={dhakaInput(campaign?.ends_at)}
            required
          />
          <Field
            name="usage_limit"
            label="Total usage limit"
            type="number"
            min={1}
            step={1}
            max={2147483647}
            defaultValue={campaign?.usage_limit ?? undefined}
            hint="Leave blank for unlimited."
          />
          <Field
            name="per_customer_limit"
            label="Limit per customer"
            type="number"
            min={1}
            step={1}
            max={2147483647}
            defaultValue={campaign?.per_customer_limit ?? undefined}
            hint="Leave blank for unlimited."
          />
          <div className="flex items-center gap-2">
            <input
              id="promo-enabled"
              name="enabled"
              type="checkbox"
              className="size-4 accent-primary"
              defaultChecked={campaign?.enabled ?? true}
            />
            <Label htmlFor="promo-enabled">Campaign enabled</Label>
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={locked}>
            {busy ? "Saving…" : "Save campaign"}
          </Button>
          <p
            role="status"
            className={error ? "text-sm text-destructive" : "subtle"}
          >
            {error || message}
          </p>
        </div>
      </form>
    </section>
  );
}

export function PromoManager({
  eventId,
  campaigns,
}: {
  eventId: string;
  campaigns: PromoCampaign[];
}) {
  const [selected, setSelected] = useState<string>();
  const edited = campaigns.find((campaign) => campaign.id === selected);
  return (
    <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)]">
      <section className="panel space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">Campaigns</h2>
          {edited && (
            <Button variant="outline" onClick={() => setSelected(undefined)}>
              New campaign
            </Button>
          )}
        </div>
        {campaigns.length ? (
          <ul className="divide-y">
            {campaigns.map((campaign) => (
              <li
                key={campaign.id}
                className="flex flex-wrap items-start justify-between gap-2 py-3"
              >
                <div className="min-w-0 space-y-1 break-words">
                  <p className="font-semibold">{campaign.code}</p>
                  <p className="subtle">
                    {campaign.kind === "fixed"
                      ? bdt(campaign.value)
                      : `${campaign.value}%`}{" "}
                    off · {campaign.enabled ? "Enabled" : "Disabled"}
                  </p>
                  <p className="subtle">
                    {dhakaDate(campaign.starts_at)} –{" "}
                    {dhakaDate(campaign.ends_at)}
                  </p>
                </div>
                <Button
                  variant="outline"
                  aria-label={`Edit ${campaign.code}`}
                  onClick={() => setSelected(campaign.id)}
                >
                  Edit
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="subtle">No promo campaigns for this event.</p>
        )}
      </section>
      <CampaignForm
        key={edited?.id ?? "new"}
        eventId={eventId}
        campaign={edited}
      />
    </div>
  );
}
