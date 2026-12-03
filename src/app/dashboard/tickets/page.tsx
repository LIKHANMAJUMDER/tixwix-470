import Link from "next/link";
import { pageSchema, pageSize } from "@/lib/checkout";
import { dhakaDate } from "@/lib/events";
import { CheckoutRepository } from "@/repositories/checkout";
import { CheckoutService } from "@/services/checkout";
import { protectedPage } from "@/services/context";

export const metadata = { title: "My tickets" };

export default async function MyTickets({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { viewer, db } = await protectedPage("customer");
  const page = pageSchema.catch(1).parse((await searchParams).page);
  const bookings = await new CheckoutService(
    new CheckoutRepository(db),
    viewer,
  ).confirmedBookings(page);
  return (
    <div className="page">
      <Link className="text-link" href="/dashboard">
        My account
      </Link>
      <h1 className="page-title mt-4">My tickets</h1>
      {bookings.length ? (
        <ul className="mt-6 grid gap-4 md:grid-cols-2">
          {bookings.slice(0, pageSize).map((booking) => (
            <li key={booking.id} className="panel">
              <h2 className="text-xl font-semibold">{booking.event_title}</h2>
              <p className="subtle mt-2">
                {booking.venue_name} · {dhakaDate(booking.starts_at)}{" "}
                (Asia/Dhaka)
              </p>
              <Link
                className="text-link mt-4 inline-block"
                href={`/checkout/${booking.id}/tickets`}
              >
                View tickets
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4">No confirmed bookings on this page.</p>
      )}
      <nav className="mt-6 flex gap-4" aria-label="Ticket pages">
        {page > 1 && (
          <Link className="text-link" href={`?page=${page - 1}`}>
            Previous page
          </Link>
        )}
        {bookings.length > pageSize && (
          <Link className="text-link" href={`?page=${page + 1}`}>
            Next page
          </Link>
        )}
      </nav>
    </div>
  );
}
