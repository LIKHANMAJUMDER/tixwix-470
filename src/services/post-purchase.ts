import "server-only";
import type { z } from "zod";
import type { Viewer } from "@/lib/domain";
import type {
  bookingAction,
  operationsAction,
  reviewAction,
  waitlistAction,
} from "@/lib/post-purchase";
import { PostPurchaseRepository } from "@/repositories/post-purchase";
import { requireRole } from "@/services/authorization";
import {
  requireDemoPayments,
  simulateDemoRefund,
} from "@/services/demo-payments";

export class PostPurchaseService {
  constructor(
    private readonly repository: PostPurchaseRepository,
    private readonly viewer: Viewer,
  ) {}

  booking(id: string) {
    requireRole(this.viewer, "customer");
    return this.repository.run("booking_care", { p_booking: id });
  }
  async changeBooking(id: string, input: z.infer<typeof bookingAction>) {
    requireRole(this.viewer, "customer");
    switch (input.action) {
      case "legacy_review":
        return {
          care: await this.repository.run("request_legacy_review", {
            p_booking: id,
          }),
        };
      case "accept":
        return {
          care: await this.repository.run("accept_reschedule", {
            p_booking: id,
            p_change: input.change_id,
          }),
        };
      case "demo": {
        requireDemoPayments();
        const refund = await this.repository.run("playable_refund", {
          p_booking: id,
          p_refund: input.refund_id,
        });
        return { refund: await simulateDemoRefund(refund, input.outcome) };
      }
      case "refund":
        return {
          refund: await this.repository.run("request_refund", {
            p_booking: id,
            p_key: input.idempotency_key,
            p_tickets: input.ticket_ids,
            p_mode: input.mode,
            p_amount: input.amount_minor,
            p_change: input.change_id,
          }),
        };
    }
  }
  waitlist(page: number, entry?: string) {
    requireRole(this.viewer, "customer");
    return this.repository.run("list_waitlist", {
      p_page: page,
      p_entry: entry ?? null,
    });
  }
  changeWaitlist(input: z.infer<typeof waitlistAction>) {
    requireRole(this.viewer, "customer");
    return input.action === "join"
      ? this.repository.run("join_waitlist", {
          p_session: input.session_id,
          p_category: input.category_id,
          p_quantity: input.quantity,
        })
      : this.repository.run("respond_to_waitlist", {
          p_entry: input.entry_id,
          p_action: input.action,
        });
  }
  operations(id: string) {
    requireRole(this.viewer, "host");
    return this.repository.run("event_operations", { p_event: id });
  }
  async changeOperations(id: string, input: z.infer<typeof operationsAction>) {
    requireRole(this.viewer, "host");
    if (input.action === "policy")
      return {
        policy: await this.repository.run("save_refund_policy", {
          p_event: id,
          p_expected: input.expected_policy,
          p_hours: input.cutoff_hours,
          p_percent: input.refund_percent,
        }),
      };
    return {
      operations: await this.repository.run("change_schedule", {
        p_event: id,
        p_key: input.idempotency_key,
        p_session: input.session_id,
        p_action: input.action,
        p_reason: input.reason,
        p_new_start: input.new_start,
        p_expected: input.expected,
      }),
    };
  }
  inbox(page: number) {
    return this.repository.run("notification_inbox", { p_page: page });
  }
  readNotice(id: string) {
    return this.repository.run("read_notification", { p_id: id });
  }
  review(page: number) {
    requireRole(this.viewer, "admin");
    return this.repository.run("post_purchase_review", { p_page: page });
  }
  async resolve(input: z.infer<typeof reviewAction>) {
    requireRole(this.viewer, "admin");
    if (input.action === "legacy")
      return {
        review: await this.repository.run("review_legacy_refund", {
          p_booking: input.booking_id,
          p_action: input.decision,
          p_cutoff: input.cutoff_hours,
          p_percent: input.refund_percent,
          p_note: input.note,
        }),
      };
    return {
      refund: await this.repository.run("resolve_refund", {
        p_refund: input.refund_id,
        p_outcome: input.outcome,
        p_note: input.note,
        p_reference: input.provider_reference,
      }),
    };
  }
}
