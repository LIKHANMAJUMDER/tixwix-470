import Image from "next/image";
import { BookingCare } from "@/components/booking-care";
import { PostPurchaseRepository } from "@/repositories/post-purchase";
import { PostPurchaseService } from "@/services/post-purchase";
import { demoPaymentsEnabled } from "@/services/demo-payments";
import Link from "next/link";
import { notFound } from "next/navigation";
import { admissionLabel, idSchema, ticketCode } from "@/lib/checkout";
import { AppError } from "@/lib/errors";
import { dhakaDate } from "@/lib/events";
import { ticketQr } from "@/lib/ticket-document";
import { CheckoutRepository } from "@/repositories/checkout";
import { CheckoutService } from "@/services/checkout";
import { protectedPage } from "@/services/context";
import { buttonVariants } from "@/components/ui/button";

export const metadata = { title: "Booking tickets" };

export default async function BookingTickets({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { db, viewer } = await protectedPage("customer");
  const parsed = idSchema.safeParse((await params).id);
  if (!parsed.success) notFound();
  const id = parsed.data;
  const service = new CheckoutService(new CheckoutRepository(db), viewer);
  const tickets = await service.bookingTickets(id).catch((error: unknown) => {
    if (error instanceof AppError && error.status === 404) notFound();
    throw error;
  });
  const cards = await Promise.all(
    tickets.map(async (ticket) => ({
      ticket,
      qr: ticket.code ? await ticketQr(ticket.code) : null,
    })),
  );
  const care = tickets.length
    ? await new PostPurchaseService(
        new PostPurchaseRepository(db),
        viewer,
      ).booking(id)
    : null;
  return (
    <div className="page">
      <Link href={`/checkout/${id}`} className="text-link">
        Back to checkout
      </Link>
      <h1 className="page-title mt-4">Booking tickets</h1>
      {tickets.length ? (
        <>
          <p className="mt-3 text-lg font-medium">{tickets[0].event_title}</p>
          <p className="subtle">
            {tickets[0].venue_name} · {dhakaDate(tickets[0].starts_at)}{" "}
            (Asia/Dhaka)
          </p>
          <p className="mt-4 text-sm">
            Show one QR code per guest. Keep your codes private until admission.
          </p>
        </>
      ) : (
        <p className="mt-4">Tickets appear after payment confirmation.</p>
      )}
      {care && <BookingCare id={id} care={care} demo={demoPaymentsEnabled()} />}
      <div className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map(({ ticket, qr }, index) => (
          <article
            key={ticket.id}
            className="panel flex flex-col items-start gap-2"
          >
            <h2 className="text-lg font-semibold">{admissionLabel(ticket)}</h2>
            {ticket.is_numbered && (
              <p className="subtle">{ticket.category_name}</p>
            )}
            {ticket.status === "canceled" && (
              <p className="text-destructive">Canceled</p>
            )}
            {ticket.status === "refund_pending" && <p>Refund in progress</p>}
            {ticket.status === "schedule_hold" && (
              <p>Admission paused for the schedule change</p>
            )}
            {ticket.checked_in_at && (
              <p className="subtle">
                Checked in {dhakaDate(ticket.checked_in_at)} (Asia/Dhaka)
              </p>
            )}
            {qr && (
              <>
                <Image
                  src={qr}
                  unoptimized
                  alt={`Admission QR for ${admissionLabel(ticket)}`}
                  width={384}
                  height={384}
                  className="mx-auto h-auto w-full max-w-52"
                />
                <p className="w-full break-all text-center font-mono text-sm">
                  {ticketCode(ticket.code)}
                </p>
                <a
                  href={`/api/tickets/${ticket.id}/download`}
                  download
                  aria-label={`Download ticket ${index + 1}`}
                  className={`${buttonVariants({ variant: "outline" })} mt-3`}
                >
                  Download ticket
                </a>
              </>
            )}
          </article>
        ))}
      </div>
    </div>
  );
}
