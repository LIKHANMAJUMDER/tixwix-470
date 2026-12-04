import type {
  BookingCare,
  EventOperations,
  Notice,
  RefundPolicy,
  RefundRecord,
  ReviewQueues,
  WaitlistEntry,
} from "./post-purchase";
import type { Inventory, Reservation } from "./reservations";
import type { EventDetail, EventRecord, EventReview } from "./events";
import type {
  AdmissionEvent,
  CheckInResult,
  ConfirmedBooking,
  PaymentAttempt,
  PaymentReceipt,
  PromoCampaign,
  ReconciliationEntry,
  Ticket,
} from "./checkout";
export type Role = "customer" | "host" | "admin";
export type ApplicationStatus = "pending" | "approved" | "rejected";
export type Profile = {
  id: string;
  display_name: string;
  created_at: string;
  updated_at: string;
};
export type UserRole = {
  user_id: string;
  role: Role;
  granted_by: string | null;
  created_at: string;
};
export type HostApplication = {
  id: string;
  applicant_id: string;
  previous_application_id: string | null;
  organizer_name: string;
  contact_email: string;
  contact_phone: string;
  description: string;
  status: ApplicationStatus;
  reviewed_by: string | null;
  reviewed_at: string | null;
  feedback: string | null;
  created_at: string;
  updated_at: string;
};
export type HostProfile = {
  user_id: string;
  application_id: string;
  organizer_name: string;
  contact_email: string;
  contact_phone: string;
  description: string;
  approved_at: string;
};
export type Review = {
  id: string;
  application_id: string;
  reviewer_id: string | null;
  decision: "approved" | "rejected";
  feedback: string | null;
  created_at: string;
};
export type Viewer = { id: string; email: string; roles: Role[] };
type Table<T> = {
  Row: T;
  Insert: Partial<T>;
  Update: Partial<T>;
  Relationships: [];
};
export type Database = {
  public: {
    Tables: {
      profiles: Table<Profile>;
      user_roles: Table<UserRole>;
      host_applications: Table<HostApplication>;
      host_profiles: Table<HostProfile>;
      host_application_reviews: Table<Review>;
      events: Table<EventRecord>;
      event_reviews: Table<EventReview>;
    };
    Views: { event_details: { Row: EventDetail; Relationships: [] } };
    Functions: {
      list_waitlist: {
        Args: { p_page: number; p_entry: string | null };
        Returns: WaitlistEntry[];
      };
      join_waitlist: {
        Args: { p_session: string; p_category: string; p_quantity: number };
        Returns: WaitlistEntry;
      };
      respond_to_waitlist: {
        Args: { p_entry: string; p_action: string };
        Returns: WaitlistEntry;
      };
      booking_care: { Args: { p_booking: string }; Returns: BookingCare };
      request_legacy_review: {
        Args: { p_booking: string };
        Returns: BookingCare;
      };
      review_legacy_refund: {
        Args: {
          p_booking: string;
          p_action: string;
          p_cutoff: number;
          p_percent: number;
          p_note: string;
        };
        Returns: Record<string, unknown>;
      };
      request_refund: {
        Args: {
          p_booking: string;
          p_key: string;
          p_tickets: string[];
          p_mode: string;
          p_amount: number;
          p_change: string | null;
        };
        Returns: RefundRecord;
      };
      playable_refund: {
        Args: { p_booking: string; p_refund: string };
        Returns: RefundRecord;
      };
      record_refund_callback: {
        Args: {
          p_reference: string;
          p_refund: string;
          p_amount: number;
          p_currency: string;
          p_outcome: string;
        };
        Returns: RefundRecord;
      };
      resolve_refund: {
        Args: {
          p_refund: string;
          p_outcome: string;
          p_note: string;
          p_reference: string;
        };
        Returns: RefundRecord;
      };
      accept_reschedule: {
        Args: { p_booking: string; p_change: string };
        Returns: BookingCare;
      };
      event_operations: { Args: { p_event: string }; Returns: EventOperations };
      save_refund_policy: {
        Args: {
          p_event: string;
          p_expected: string;
          p_hours: number;
          p_percent: number;
        };
        Returns: RefundPolicy;
      };
      change_schedule: {
        Args: {
          p_event: string;
          p_key: string;
          p_session: string | null;
          p_action: string;
          p_reason: string;
          p_new_start: string | null;
          p_expected: Record<
            string,
            { revision: number; starts_at: string; ends_at: string | null }
          >;
        };
        Returns: EventOperations;
      };
      run_waitlist_sweep: { Args: { p_limit: number }; Returns: number };
      deliver_notices: {
        Args: { p_limit: number };
        Returns: Record<string, number>;
      };
      notification_inbox: { Args: { p_page: number }; Returns: Notice[] };
      read_notification: {
        Args: { p_id: string };
        Returns: { id: string; read_at: string };
      };
      post_purchase_review: { Args: { p_page: number }; Returns: ReviewQueues };
      session_availability: { Args: { p_session: string }; Returns: Inventory };
      create_reservation: {
        Args: {
          p_session: string;
          p_key: string;
          p_seats: string[];
          p_ga: { category_id: string; quantity: number }[];
        };
        Returns: Reservation;
      };
      reservation: {
        Args: { p_id: string; p_release: boolean };
        Returns: Reservation;
      };
      apply_checkout_promo: {
        Args: { p_id: string; p_code: string | null };
        Returns: Reservation;
      };
      begin_demo_payment: {
        Args: {
          p_id: string;
          p_key: string;
          p_quote_version: number;
          p_policy: string;
        };
        Returns: PaymentAttempt;
      };
      playable_demo_payment: {
        Args: { p_booking: string; p_attempt: string };
        Returns: PaymentAttempt;
      };
      record_demo_callback: {
        Args: {
          p_provider_event: string;
          p_attempt: string;
          p_booking: string;
          p_amount: number;
          p_currency: string;
          p_outcome: "succeeded" | "failed";
        };
        Returns: PaymentReceipt;
      };
      list_promos: { Args: { p_event: string }; Returns: PromoCampaign[] };
      save_promo: {
        Args: {
          p_event: string;
          p_id: string | null;
          p_version: number | null;
          p_data: Omit<PromoCampaign, "id" | "event_id" | "version">;
        };
        Returns: PromoCampaign;
      };
      booking_tickets: { Args: { p_booking: string }; Returns: Ticket[] };
      owned_ticket: { Args: { p_ticket: string }; Returns: Ticket };
      confirmed_bookings: {
        Args: { p_page: number };
        Returns: ConfirmedBooking[];
      };
      admission_events: {
        Args: Record<never, never>;
        Returns: AdmissionEvent[];
      };
      check_in_ticket: {
        Args: { p_event: string; p_session: string; p_code: string };
        Returns: CheckInResult;
      };
      reconciliation_queue: {
        Args: { p_page: number };
        Returns: ReconciliationEntry[];
      };
      assign_seating: {
        Args: {
          p_event: string;
          p_version: number;
          p_category: string;
          p_rows: number;
          p_columns: number;
        };
        Returns: undefined;
      };
      save_event: {
        Args: {
          p_id: string | null;
          p_version: number | null;
          p_data: Record<string, unknown>;
        };
        Returns: EventRecord;
      };
      transition_event: {
        Args: {
          p_id: string;
          p_version: number;
          p_action: string;
          p_feedback: string | null;
        };
        Returns: EventRecord;
      };
      search_events: {
        Args: {
          p_query: string;
          p_category: string;
          p_location: string;
          p_date: string | null;
          p_page: number;
        };
        Returns: {
          events: EventDetail[];
          total: number;
          page: number;
          pageSize: number;
        };
      };
      has_role: { Args: { requested_role: string }; Returns: boolean };
      submit_host_application: {
        Args: {
          p_organizer_name: string;
          p_contact_email: string;
          p_contact_phone: string;
          p_description: string;
        };
        Returns: HostApplication;
      };
      review_host_application: {
        Args: {
          p_application_id: string;
          p_decision: string;
          p_feedback: string | null;
        };
        Returns: HostApplication;
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};
