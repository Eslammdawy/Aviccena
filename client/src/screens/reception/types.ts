import type { ReservationStatus } from "../../api/types";

export interface BookingDraftState {
  doctorId: string;
  date: string;
  dateManuallyEdited: boolean;
  time: string;
  patientName: string;
  phone: string;
  room: string;
}

export interface ScheduleFiltersState {
  date: string;
  doctorId: number | null;
  status: "all" | ReservationStatus;
}

export type BookingFieldKey =
  | "doctorId"
  | "date"
  | "time"
  | "patientName"
  | "phone"
  | "room";

export type BookingFieldErrors = Partial<Record<BookingFieldKey, string>>;

export type HighlightState = {
  kind: "new" | "taken";
  reservationId: number;
} | null;

export type ReceptionBannerState =
  | {
      kind: "booking_created";
      reference: string;
      date: string;
      time: string;
      filtersReset: boolean;
    }
  | {
      kind: "message";
      tone: "success" | "warning" | "error" | "neutral";
      text: string;
    }
  | null;

/**
 * Intentionally excludes patientName and phone so status confirmation
 * dialogs can never display or leak patient PII.
 */
export type StatusDialogRequest =
  | {
      kind: "cancel";
      reservationId: number;
      time: string;
      doctorLabel: string;
      fromStatus: "booked";
      toStatus: "cancelled";
    }
  | {
      kind: "correction";
      reservationId: number;
      time: string;
      doctorLabel: string;
      fromStatus: "completed" | "no_show";
      toStatus: "booked" | "completed" | "no_show";
    };
