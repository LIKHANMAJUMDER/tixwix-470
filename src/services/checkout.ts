import "server-only";
import type { z } from "zod";
import type { Viewer } from "@/lib/domain";
import type {
  admissionSchema,
  savePromoSchema,
  startPaymentSchema,
  demoOutcome,
} from "@/lib/checkout";
import { AppError } from "@/lib/errors";
import { CheckoutRepository } from "@/repositories/checkout";
import { requireRole } from "@/services/authorization";
import {
  requireDemoPayments,
  simulateDemoPayment,
} from "@/services/demo-payments";

export class CheckoutService {
  constructor(
    readonly repository: CheckoutRepository,
    private readonly viewer: Viewer,
  ) {}

  applyPromo(booking: string, code: string | null) {
    requireRole(this.viewer, "customer");
    return this.repository.applyPromo(booking, code);
  }
  startPayment(booking: string, input: z.infer<typeof startPaymentSchema>) {
    requireRole(this.viewer, "customer");
    requireDemoPayments();
    return this.repository.startPayment(
      booking,
      input.idempotency_key,
      input.quote_version,
      input.refund_policy_id,
    );
  }
  async pay(
    booking: string,
    attempt: string,
    outcome: z.infer<typeof demoOutcome>,
  ) {
    requireRole(this.viewer, "customer");
    requireDemoPayments();
    const payable = await this.repository.playablePayment(booking, attempt);
    return simulateDemoPayment(payable, outcome);
  }
  campaigns(event: string) {
    this.requireManager();
    return this.repository.campaigns(event);
  }
  saveCampaign(event: string, input: z.infer<typeof savePromoSchema>) {
    this.requireManager();
    return this.repository.saveCampaign(event, input);
  }
  bookingTickets(booking: string) {
    requireRole(this.viewer, "customer");
    return this.repository.bookingTickets(booking);
  }
  ticket(id: string) {
    requireRole(this.viewer, "customer");
    return this.repository.ticket(id);
  }
  confirmedBookings(page: number) {
    requireRole(this.viewer, "customer");
    return this.repository.confirmedBookings(page);
  }
  admissionEvents() {
    this.requireManager();
    return this.repository.admissionEvents();
  }
  checkIn(input: z.infer<typeof admissionSchema>) {
    this.requireManager();
    return this.repository.checkIn(input);
  }
  reconciliation(page: number) {
    requireRole(this.viewer, "admin");
    return this.repository.reconciliation(page);
  }
  private requireManager() {
    if (
      !this.viewer.roles.includes("host") &&
      !this.viewer.roles.includes("admin")
    )
      throw new AppError(403, "Event management access required.", "FORBIDDEN");
  }
}
