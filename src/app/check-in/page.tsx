import { redirect } from "next/navigation";
import { CheckInPanel } from "@/components/check-in-panel";
import { CheckoutRepository } from "@/repositories/checkout";
import { CheckoutService } from "@/services/checkout";
import { protectedPage } from "@/services/context";

export const metadata = { title: "Ticket check-in" };

export default async function CheckIn({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>;
}) {
  const { db, viewer } = await protectedPage();
  if (!viewer.roles.includes("host") && !viewer.roles.includes("admin"))
    redirect("/dashboard?notice=access");
  const service = new CheckoutService(new CheckoutRepository(db), viewer);
  const [events, params] = await Promise.all([
    service.admissionEvents(),
    searchParams,
  ]);
  return (
    <div className="page">
      <h1 className="page-title">Ticket check-in</h1>
      <CheckInPanel events={events} defaultEvent={params.event} />
    </div>
  );
}
