import Link from "next/link";
import { pageSchema, pageSize, reconciliationMessages } from "@/lib/checkout";
import { bdt, dhakaDate } from "@/lib/events";
import { CheckoutRepository } from "@/repositories/checkout";
import { CheckoutService } from "@/services/checkout";
import { protectedPage } from "@/services/context";

export const metadata = { title: "Payment reconciliation" };

export default async function Payments({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { db, viewer } = await protectedPage("admin");
  const page = pageSchema.catch(1).parse((await searchParams).page);
  const entries = await new CheckoutService(
    new CheckoutRepository(db),
    viewer,
  ).reconciliation(page);
  return (
    <div className="page">
      <Link className="text-link" href="/admin/events">
        Event review queue
      </Link>
      <Link className="text-link ml-4" href="/admin/post-purchase">
        Refund and notification review
      </Link>
      <h1 className="page-title mt-4">Payment reconciliation</h1>
      <p className="mt-3 text-muted-foreground">
        Verified demo results that require an administrator to review.
      </p>
      {entries.length ? (
        <ul className="mt-6 grid gap-4 md:grid-cols-2">
          {entries.slice(0, pageSize).map((entry) => (
            <li key={entry.reference} className="panel space-y-2">
              <h2 className="text-lg font-semibold">{entry.event_title}</h2>
              <p>{reconciliationMessages[entry.reason]}</p>
              <p className="subtle">
                {dhakaDate(entry.received_at)} (Asia/Dhaka) · Reported{" "}
                {entry.outcome}
              </p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt>Expected</dt>
                <dd>{bdt(entry.expected_amount_minor)}</dd>
                <dt>Reported</dt>
                <dd>
                  {entry.currency === "BDT"
                    ? bdt(entry.amount_minor)
                    : `${entry.currency} ${entry.amount_minor} minor units`}
                </dd>
                <dt>Booking status</dt>
                <dd className="capitalize">{entry.booking_state}</dd>
                <dt>Reference</dt>
                <dd className="break-all font-mono">{entry.reference}</dd>
                <dt>Booking</dt>
                <dd className="break-all font-mono">{entry.booking_id}</dd>
                <dt>Attempt</dt>
                <dd className="break-all font-mono">{entry.attempt_id}</dd>
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-6">No reconciliation records on this page.</p>
      )}
      <nav className="mt-6 flex gap-4" aria-label="Payment pages">
        {page > 1 && (
          <Link className="text-link" href={`?page=${page - 1}`}>
            Previous page
          </Link>
        )}
        {entries.length > pageSize && (
          <Link className="text-link" href={`?page=${page + 1}`}>
            Next page
          </Link>
        )}
      </nav>
    </div>
  );
}
