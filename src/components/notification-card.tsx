"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { usePostPurchaseAction } from "@/components/post-purchase-action";
import { dhakaDate } from "@/lib/events";
import type { Notice } from "@/lib/post-purchase";

export function NotificationCard({ notice }: { notice: Notice }) {
  const { run, busy, error } = usePostPurchaseAction("/api/notifications");
  return (
    <article className="panel space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="text-lg font-semibold">{notice.title}</h2>
        <p className="subtle">
          {notice.read_at ? "Read" : "Unread"} ·{" "}
          {dhakaDate(notice.delivered_at)} (Asia/Dhaka)
        </p>
      </div>
      <p>{notice.message}</p>
      <div className="flex flex-wrap items-center gap-3">
        {notice.booking_id && (
          <Link
            className="text-link"
            href={`/checkout/${notice.booking_id}/tickets#booking-options`}
          >
            Open booking
          </Link>
        )}
        {notice.waitlist_id && (
          <Link
            className="text-link"
            href={`/dashboard/waitlist?entry=${notice.waitlist_id}#${notice.waitlist_id}`}
          >
            Open waitlist entry
          </Link>
        )}
        {!notice.read_at && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => run({ id: notice.id })}
          >
            Mark as read
          </Button>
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
