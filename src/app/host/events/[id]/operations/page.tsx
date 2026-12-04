import Link from "next/link";
import { notFound } from "next/navigation";
import { EventOperations } from "@/components/event-operations";
import { idSchema } from "@/lib/checkout";
import { AppError } from "@/lib/errors";
import { PostPurchaseRepository } from "@/repositories/post-purchase";
import { PostPurchaseService } from "@/services/post-purchase";
import { protectedPage } from "@/services/context";

export const metadata = { title: "Schedule and refund policy" };

export default async function EventOperationsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { db, viewer } = await protectedPage("host");
  const parsed = idSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const service = new PostPurchaseService(
    new PostPurchaseRepository(db),
    viewer,
  );
  const operations = await service
    .operations(parsed.data)
    .catch((error: unknown) => {
      if (error instanceof AppError && error.status === 404) notFound();
      throw error;
    });
  return (
    <div className="page">
      <Link className="text-link" href={`/host/events/${parsed.data}`}>
        Back to event
      </Link>
      <h1 className="page-title mt-4">Schedule and refund policy</h1>
      <p className="mt-3 text-lg">{operations.title}</p>
      <EventOperations id={parsed.data} operations={operations} />
    </div>
  );
}
