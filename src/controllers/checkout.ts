import {
  body,
  endpoint,
  json,
  mutationGuard,
  rawBody,
} from "@/controllers/http";
import {
  admissionSchema,
  checkoutPromoSchema,
  demoOutcome,
  idSchema,
  pageSchema,
  pageSize,
  savePromoSchema,
  startPaymentSchema,
} from "@/lib/checkout";
import { AppError } from "@/lib/errors";
import { ticketDocument } from "@/lib/ticket-document";
import { CheckoutRepository } from "@/repositories/checkout";
import { CheckoutService } from "@/services/checkout";
import { requestContext } from "@/services/context";
import { processDemoCallback } from "@/services/demo-payments";
import { z } from "zod";

async function workflow(request: Request) {
  const context = await requestContext(request);
  if (!context)
    throw new AppError(401, "Sign in to continue.", "UNAUTHENTICATED");
  return new CheckoutService(
    new CheckoutRepository(context.db),
    context.viewer,
  );
}

export function checkoutPromo(request: Request, booking: string) {
  return endpoint(async () => {
    mutationGuard(request);
    const service = await workflow(request);
    const { code } = checkoutPromoSchema.parse(await body(request));
    return json({
      reservation: await service.applyPromo(idSchema.parse(booking), code),
    });
  });
}

export function startPayment(request: Request, booking: string) {
  return endpoint(async () => {
    mutationGuard(request);
    const service = await workflow(request);
    const input = startPaymentSchema.parse(await body(request));
    return json({
      attempt: await service.startPayment(idSchema.parse(booking), input),
    });
  });
}

export function simulatePayment(
  request: Request,
  booking: string,
  attempt: string,
) {
  return endpoint(async () => {
    mutationGuard(request);
    const service = await workflow(request);
    const { outcome } = z
      .object({ outcome: demoOutcome })
      .parse(await body(request));
    const bookingId = idSchema.parse(booking);
    const receipt = await service.pay(
      bookingId,
      idSchema.parse(attempt),
      outcome,
    );
    return json({ receipt, redirect: `/checkout/${bookingId}` });
  });
}

export function demoCallback(request: Request) {
  return endpoint(async () => {
    if (
      request.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() !== "application/json"
    )
      throw new AppError(415, "Send an application/json callback.");
    return json({
      receipt: await processDemoCallback(
        await rawBody(request),
        request.headers.get("x-tixwix-demo-signature"),
      ),
    });
  });
}

export function campaigns(request: Request, event: string) {
  return endpoint(async () => {
    const service = await workflow(request);
    return json({ campaigns: await service.campaigns(idSchema.parse(event)) });
  });
}

export function saveCampaign(request: Request, event: string) {
  return endpoint(async () => {
    mutationGuard(request);
    const service = await workflow(request);
    const input = savePromoSchema.parse(await body(request));
    return json(
      { campaign: await service.saveCampaign(idSchema.parse(event), input) },
      input.id ? 200 : 201,
    );
  });
}

export function bookingTickets(request: Request, booking: string) {
  return endpoint(async () => {
    const service = await workflow(request);
    return json({
      tickets: await service.bookingTickets(idSchema.parse(booking)),
    });
  });
}

export function ticketDownload(request: Request, id: string) {
  return endpoint(async () => {
    const service = await workflow(request);
    const ticket = await service.ticket(idSchema.parse(id));
    if (ticket.status !== "valid" || !ticket.code)
      throw new AppError(
        409,
        "This ticket is currently unavailable for admission.",
      );
    return new Response(await ticketDocument(ticket), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `attachment; filename="tixwix-ticket-${ticket.id}.html"`,
        "Cache-Control": "private, no-store",
        Vary: "Cookie, Authorization",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'",
      },
    });
  });
}

function requestedPage(request: Request) {
  return pageSchema.parse(
    new URL(request.url).searchParams.get("page") ?? undefined,
  );
}

export function confirmedBookings(request: Request) {
  return endpoint(async () => {
    const service = await workflow(request);
    const page = requestedPage(request);
    const bookings = await service.confirmedBookings(page);
    return json({
      bookings: bookings.slice(0, pageSize),
      page,
      has_more: bookings.length > pageSize,
    });
  });
}

export function admissionEvents(request: Request) {
  return endpoint(async () => {
    const service = await workflow(request);
    return json({ events: await service.admissionEvents() });
  });
}

export function checkIn(request: Request) {
  return endpoint(async () => {
    mutationGuard(request);
    const service = await workflow(request);
    return json({
      result: await service.checkIn(admissionSchema.parse(await body(request))),
    });
  });
}

export function reconciliation(request: Request) {
  return endpoint(async () => {
    const service = await workflow(request);
    const page = requestedPage(request);
    const entries = await service.reconciliation(page);
    return json({
      entries: entries.slice(0, pageSize),
      page,
      has_more: entries.length > pageSize,
    });
  });
}
