import type {
  CreateTransactionPayload,
  PatientSource,
  PaymentMethod,
  Reservation,
  Transaction,
  TransactionListItem,
  TransactionsDateWindow,
  TransactionsSummary,
} from "../../api/types";

export type BillingDateMode = "single" | "range";

export interface BillingFiltersState {
  mode: BillingDateMode;
  singleDate: string;
  fromDate: string;
  toDate: string;
  doctorId: number | null;
  paymentMethod: PaymentMethod | null;
  includeVoided: boolean;
}

export interface BillingDataState {
  transactions: TransactionListItem[];
  nextBeforeId: number | null;
  summary: TransactionsSummary | null;
  dateWindow: TransactionsDateWindow | null;
  loadedMode: BillingDateMode;
}

export interface DoctorDisplayInfo {
  name: string;
  inactive: boolean;
}

export interface DoctorFilterOption {
  id: number;
  name: string;
  specialty: string | null;
  active: boolean;
}

export type NewBillPendingDialog =
  | "none"
  | "confirm_save"
  | "confirm_duplicate"
  | "confirm_clear"
  | "confirm_discard";

export interface LockedBillState {
  payload: CreateTransactionPayload;
  doctorName: string;
  linkedBookingReference: string | null;
  linkedBookingTime: string | null;
  lockedAtMs: number;
  startedOnEarlierDay: boolean;
  keyReusedError: boolean;
}

export interface NewBillDraftState {
  doctorId: string;
  reservationId: number | null;
  amountInput: string;
  patientSource: PatientSource | null;
  clinicPercentInput: string;
  vezeetaPercentInput: string;
  paymentMethod: PaymentMethod | null;
  idempotencyKey: string;
  businessDate: string;
  businessDateConfirmedFromServer: boolean;
  pendingDialog: NewBillPendingDialog;
  duplicateExistingCount: number | null;
  lockedState: LockedBillState | null;
}

export interface DoctorBookingsSliceState {
  doctorId: number | null;
  date: string | null;
  reservations: Reservation[];
}

export interface BillSavedBannerInfo {
  reference: string;
  amount: number;
  clinicAmount: number;
  platformAmount: number;
  doctorAmount: number;
  filtersChanged: boolean;
  clearedFilters: boolean;
}

export type NewBillTransactionSummary = Pick<
  Transaction,
  "id" | "reference" | "amount" | "clinicAmount" | "platformAmount" | "doctorAmount"
>;
