import Link from "next/link";
import { WaitlistCard } from "@/components/waitlist";
import { idSchema, pageSchema, pageSize } from "@/lib/checkout";
import { PostPurchaseRepository } from "@/repositories/post-purchase";
import { PostPurchaseService } from "@/services/post-purchase";
import { protectedPage } from "@/services/context";

export const metadata = { title: "My waitlist" };

export default async function WaitlistPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; entry?: string }>;
}) {
  const { db, viewer } = await protectedPage("customer");
  const params = await searchParams;
  const page = pageSchema.catch(1).parse(params.page);
  const entry = idSchema.safeParse(params.entry).data;
  const service = new PostPurchaseService(
    new PostPurchaseRepository(db),
    viewer,
  );
  const entries = await service.waitlist(page, entry);
  return (
    <div className="page">
      <Link
        className="text-link"
        href={entry ? "/dashboard/waitlist" : "/dashboard"}
      >
        {entry ? "All waitlist entries" : "My account"}
      </Link>
      <h1 className="page-title mt-4">My waitlist</h1>
      <div className="mt-6 grid gap-4">
        {entries.length ? (
          entries
            .slice(0, pageSize)
            .map((item) => <WaitlistCard key={item.id} entry={item} />)
        ) : (
          <p className="panel">
            {entry
              ? "This waitlist entry is unavailable."
              : "No entries on this page."}
          </p>
        )}
      </div>
      <nav className="mt-6 flex gap-4" aria-label="Waitlist pages">
        {page > 1 && !entry && (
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
