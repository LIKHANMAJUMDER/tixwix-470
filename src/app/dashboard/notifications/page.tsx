import Link from "next/link";
import { NotificationCard } from "@/components/notification-card";
import { pageSchema, pageSize } from "@/lib/checkout";
import { PostPurchaseRepository } from "@/repositories/post-purchase";
import { PostPurchaseService } from "@/services/post-purchase";
import { protectedPage } from "@/services/context";

export const metadata = { title: "Notifications" };

export default async function NotificationsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { db, viewer } = await protectedPage();
  const page = pageSchema.catch(1).parse((await searchParams).page);
  const entries = await new PostPurchaseService(
    new PostPurchaseRepository(db),
    viewer,
  ).inbox(page);
  return (
    <div className="page">
      <Link className="text-link" href="/dashboard">
        My account
      </Link>
      <h1 className="page-title mt-4">Notifications</h1>
      <div className="mt-6 grid gap-4">
        {entries.length ? (
          entries
            .slice(0, pageSize)
            .map((item) => <NotificationCard key={item.id} notice={item} />)
        ) : (
          <p className="panel">No notifications on this page.</p>
        )}
      </div>
      <nav className="mt-6 flex gap-4" aria-label="Notification pages">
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
