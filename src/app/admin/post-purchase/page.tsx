import Link from "next/link";
import {
  LegacyPolicyReview,
  OverallRefundReview,
} from "@/components/post-purchase-review";
import { pageSchema, pageSize } from "@/lib/checkout";
import { dhakaDate } from "@/lib/events";
import { PostPurchaseRepository } from "@/repositories/post-purchase";
import { PostPurchaseService } from "@/services/post-purchase";
import { protectedPage } from "@/services/context";

export const metadata = { title: "Refund and notification review" };

export default async function PostPurchaseReview({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { db, viewer } = await protectedPage("admin");
  const page = pageSchema.catch(1).parse((await searchParams).page);
  const review = await new PostPurchaseService(
    new PostPurchaseRepository(db),
    viewer,
  ).review(page);
  return (
    <div className="page space-y-6">
      <div>
        <Link className="text-link" href="/admin/payments">
          Payment reconciliation
        </Link>
        <h1 className="page-title mt-4">Refund and notification review</h1>
      </div>
      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Refund reconciliation</h2>
        {review.refunds.length ? (
          review.refunds
            .slice(0, pageSize)
            .map((refund) => (
              <OverallRefundReview key={refund.id} refund={refund} />
            ))
        ) : (
          <p>No open refunds on this page.</p>
        )}
      </section>
      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Legacy purchase policies</h2>
        {review.legacy_reviews.length ? (
          review.legacy_reviews
            .slice(0, pageSize)
            .map((item) => (
              <LegacyPolicyReview key={item.booking_id} review={item} />
            ))
        ) : (
          <p>No pending policy reviews on this page.</p>
        )}
      </section>
      <section className="grid gap-3">
        <h2 className="text-xl font-semibold">Failed notifications</h2>
        {review.notification_failures.length ? (
          review.notification_failures.slice(0, pageSize).map((item) => (
            <article key={item.id} className="panel">
              <p className="capitalize">
                {item.kind} · In-app delivery · {item.attempts} attempts
              </p>
              <p className="subtle break-all">
                {dhakaDate(item.completed_at)} (Asia/Dhaka) · {item.id} ·{" "}
                {item.error_code}
              </p>
            </article>
          ))
        ) : (
          <p>No failed notification jobs on this page.</p>
        )}
      </section>
      <nav className="flex gap-4" aria-label="Review pages">
        {page > 1 && (
          <Link className="text-link" href={`?page=${page - 1}`}>
            Previous page
          </Link>
        )}
        {Object.values(review).some((entries) => entries.length > pageSize) && (
          <Link className="text-link" href={`?page=${page + 1}`}>
            Next page
          </Link>
        )}
      </nav>
    </div>
  );
}
