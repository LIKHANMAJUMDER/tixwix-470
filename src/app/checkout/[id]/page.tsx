import { notFound } from "next/navigation";
import { protectedPage } from "@/services/context";
import { CheckoutPanel } from "@/components/checkout-panel";
import { idSchema } from "@/lib/checkout";
import { AppError } from "@/lib/errors";
import { ReservationRepository } from "@/repositories/reservations";
import { ReservationService } from "@/services/reservations";
import { demoPaymentsEnabled } from "@/services/demo-payments";

export const metadata = { title: "Checkout" };
export default async function Checkout({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { db, viewer } = await protectedPage("customer");
  const parsed = idSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const service = new ReservationService(new ReservationRepository(db), viewer);
  const booking = await service.get(parsed.data).catch((error: unknown) => {
    if (error instanceof AppError && error.status === 404) notFound();
    throw error;
  });
  return (
    <div className="page">
      <CheckoutPanel booking={booking} demo={demoPaymentsEnabled()} />
    </div>
  );
}
