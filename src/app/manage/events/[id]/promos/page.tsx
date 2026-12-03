import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PromoManager } from "@/components/promo-manager";
import { idSchema } from "@/lib/checkout";
import { AppError } from "@/lib/errors";
import { CheckoutRepository } from "@/repositories/checkout";
import { EventRepository } from "@/repositories/events";
import { CheckoutService } from "@/services/checkout";
import { protectedPage } from "@/services/context";

export const metadata = { title: "Promo campaigns" };

export default async function EventPromos({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { db, viewer } = await protectedPage();
  const admin = viewer.roles.includes("admin");
  if (!admin && !viewer.roles.includes("host"))
    redirect("/dashboard?notice=access");
  const parsed = idSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const id = parsed.data;
  const service = new CheckoutService(new CheckoutRepository(db), viewer);
  const campaigns = await service.campaigns(id).catch((error: unknown) => {
    if (error instanceof AppError && [403, 404].includes(error.status))
      notFound();
    throw error;
  });
  const event = await new EventRepository(db).find(id);
  if (!event) notFound();

  return (
    <div className="page">
      <Link
        className="text-link"
        href={`/${admin ? "admin" : "host"}/events/${id}`}
      >
        Back to event
      </Link>
      <h1 className="page-title mt-4">Promo campaigns</h1>
      <p className="mt-3 text-lg font-medium">
        {event.title || "Untitled event"}
      </p>
      <PromoManager eventId={id} campaigns={campaigns} />
    </div>
  );
}
