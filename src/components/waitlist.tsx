"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { usePostPurchaseAction } from "@/components/post-purchase-action";
import { dhakaDate } from "@/lib/events";
import type { WaitlistEntry } from "@/lib/post-purchase";
import type { Inventory } from "@/lib/reservations";

export function WaitlistJoin({ inventory }: { inventory: Inventory }) {
  const [category, setCategory] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [joined, setJoined] = useState(false);
  const { run, busy, error } = usePostPurchaseAction("/api/waitlist");
  const chosen = inventory.categories.find((item) => item.id === category);
  const available =
    chosen?.remaining ??
    inventory.seats.filter(
      (seat) => seat.available && seat.category_id === category,
    ).length;
  return (
    <form
      className="mt-6 space-y-3 rounded-md border p-4"
      onSubmit={(event) => {
        event.preventDefault();
        void run(
          {
            action: "join",
            session_id: inventory.session_id,
            category_id: category,
            quantity,
          },
          () => setJoined(true),
        );
      }}
    >
      <h3 className="font-semibold">Waitlist</h3>
      <p className="subtle">Join if your requested quantity is unavailable.</p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">
          Category
          <select
            className="h-9 rounded-md border bg-background px-2"
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              setJoined(false);
            }}
          >
            <option value="">Choose a category</option>
            {inventory.categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Waitlist quantity
          <Input
            className="w-24"
            type="number"
            min={1}
            max={20}
            value={Number.isNaN(quantity) ? "" : quantity}
            onChange={(event) => {
              setQuantity(event.target.valueAsNumber);
              setJoined(false);
            }}
            required
          />
        </label>
        <Button
          type="submit"
          variant="outline"
          disabled={
            busy ||
            joined ||
            !chosen ||
            !(quantity > available && quantity <= 20)
          }
        >
          Join waitlist
        </Button>
        <Link className="text-link text-sm" href="/dashboard/waitlist">
          My waitlist
        </Link>
      </div>
      {joined && (
        <p role="status">Open My waitlist to see your current status.</p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

export function WaitlistCard({ entry }: { entry: WaitlistEntry }) {
  const { run, busy, error } = usePostPurchaseAction("/api/waitlist");
  return (
    <article id={entry.id} className="panel space-y-3">
      <h2 className="text-lg font-semibold">
        <Link href={`/events/${entry.event_slug}`} className="text-link">
          {entry.event_title}
        </Link>
      </h2>
      <p>
        {entry.quantity} × {entry.category_name} · {dhakaDate(entry.starts_at)}{" "}
        (Asia/Dhaka)
      </p>
      <p className="capitalize">Status {entry.state}</p>
      {entry.state === "offered" && (
        <p>Respond by {dhakaDate(entry.deadline)} (Asia/Dhaka).</p>
      )}
      <div className="flex flex-wrap gap-3">
        {entry.state === "offered" && (
          <Button
            disabled={busy}
            onClick={() => run({ action: "accept", entry_id: entry.id })}
          >
            Accept offer
          </Button>
        )}
        {(entry.state === "queued" || entry.state === "offered") && (
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => run({ action: "leave", entry_id: entry.id })}
          >
            {entry.state === "offered" ? "Decline offer" : "Leave waitlist"}
          </Button>
        )}
        {entry.booking_id && (
          <Link href={`/checkout/${entry.booking_id}`} className="text-link">
            Open checkout
          </Link>
        )}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </article>
  );
}
