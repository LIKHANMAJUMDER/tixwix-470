import {
  body,
  endpoint,
  json,
  mutationGuard,
  rawBody,
} from "@/controllers/http";
import { idSchema, pageSchema, pageSize } from "@/lib/checkout";
import { AppError } from "@/lib/errors";
import {
  bookingAction,
  operationsAction,
  reviewAction,
  waitlistAction,
} from "@/lib/post-purchase";
import { PostPurchaseRepository } from "@/repositories/post-purchase";
import { requestContext } from "@/services/context";
import { PostPurchaseService } from "@/services/post-purchase";
import { processDemoRefundCallback } from "@/services/demo-payments";
import { z } from "zod";

async function workflow(request: Request) {
  const context = await requestContext(request);
  if (!context)
    throw new AppError(401, "Sign in to continue.", "UNAUTHENTICATED");
  return new PostPurchaseService(
    new PostPurchaseRepository(context.db),
    context.viewer,
  );
}
function read(
  request: Request,
  action: (service: PostPurchaseService) => Promise<unknown>,
) {
  return endpoint(async () => json(await action(await workflow(request))));
}
function write<T>(
  request: Request,
  schema: z.ZodType<T>,
  action: (service: PostPurchaseService, input: T) => Promise<unknown>,
) {
  return endpoint(async () => {
    mutationGuard(request);
    const service = await workflow(request);
    return json(await action(service, schema.parse(await body(request))));
  });
}
function page(request: Request) {
  return pageSchema.parse(
    new URL(request.url).searchParams.get("page") ?? undefined,
  );
}
export function getBookingCare(request: Request, id: string) {
  return read(request, async (service) => ({
    care: await service.booking(idSchema.parse(id)),
  }));
}
export function updateBookingCare(request: Request, id: string) {
  return write(request, bookingAction, (service, input) =>
    service.changeBooking(idSchema.parse(id), input),
  );
}
export function getOperations(request: Request, id: string) {
  return read(request, async (service) => ({
    operations: await service.operations(idSchema.parse(id)),
  }));
}
export function updateOperations(request: Request, id: string) {
  return write(request, operationsAction, (service, input) =>
    service.changeOperations(idSchema.parse(id), input),
  );
}
export function getWaitlist(request: Request) {
  return read(request, async (service) => {
    const current = page(request);
    const entry = idSchema
      .optional()
      .parse(new URL(request.url).searchParams.get("entry") ?? undefined);
    const entries = await service.waitlist(current, entry);
    return {
      entries: entries.slice(0, pageSize),
      page: current,
      has_more: entries.length > pageSize,
    };
  });
}
export function updateWaitlist(request: Request) {
  return write(request, waitlistAction, async (service, input) => {
    const entry = await service.changeWaitlist(input);
    return {
      entry,
      redirect: entry.booking_id ? `/checkout/${entry.booking_id}` : undefined,
    };
  });
}
export function getInbox(request: Request) {
  return read(request, async (service) => {
    const current = page(request);
    const entries = await service.inbox(current);
    return {
      entries: entries.slice(0, pageSize),
      page: current,
      has_more: entries.length > pageSize,
    };
  });
}
export function updateInbox(request: Request) {
  return write(request, z.object({ id: idSchema }), async (service, input) => ({
    notice: await service.readNotice(input.id),
  }));
}
export function getReview(request: Request) {
  return read(request, async (service) => {
    const current = page(request);
    return { queues: await service.review(current), page: current };
  });
}
export function updateReview(request: Request) {
  return write(request, reviewAction, (service, input) =>
    service.resolve(input),
  );
}
export function refundProviderCallback(request: Request) {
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
      refund: await processDemoRefundCallback(
        await rawBody(request),
        request.headers.get("x-tixwix-demo-refund-signature"),
      ),
    });
  });
}
