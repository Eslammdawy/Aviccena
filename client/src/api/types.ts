export type UserRole = "receptionist" | "manager";

export interface AuthBranch {
  id: number;
  code: string;
  name: string;
}

export interface AuthenticatedUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId: number | null;
  mustChangePassword: boolean;
  branches: AuthBranch[];
}

export interface AuthUserResponse {
  user: AuthenticatedUser;
}

export interface BranchesResponse {
  branches: AuthBranch[];
  defaultBranchId: number | null;
}

export interface HealthResponse {
  status?: unknown;
  database?: unknown;
}

export interface StructuredErrorPayload {
  error?: {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  };
}

export interface ManagedUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId: number | null;
  active: boolean;
  mustChangePassword: boolean;
  branches: AuthBranch[];
  createdAt: string;
  updatedAt: string;
}

export interface UserReviewState {
  preservedBranches: AuthBranch[];
  reviewVersion: string;
}

export interface UsersListResponse {
  users: ManagedUser[];
}

export interface UserDetailResponse {
  user: ManagedUser;
  review: UserReviewState;
}

export interface UserMutationResponse {
  user: ManagedUser;
}

export interface UserWithTempPasswordResponse {
  user: ManagedUser;
  temporaryPassword: string;
}

export interface CreateUserPayload {
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId?: number | null;
  branchIds?: number[];
}

export interface UpdateUserPayload {
  fullName?: string;
  role?: UserRole;
  defaultBranchId?: number | null;
  branchIds?: number[];
  confirmMembershipReview?: boolean;
  reviewVersion?: string;
}

export interface Doctor {
  id: number;
  name: string;
  specialty: string;
  active: boolean;
}

export interface DoctorsListResponse {
  doctors: Doctor[];
}

export interface DoctorMutationResponse {
  doctor: Doctor;
}

export interface CreateDoctorPayload {
  branchId: number;
  name: string;
  specialty: string;
}

export interface UpdateDoctorPayload {
  branchId: number;
  name?: string;
  specialty?: string;
  active?: boolean;
}

export type ReservationStatus = "booked" | "completed" | "cancelled" | "no_show";

export interface Reservation {
  id: number;
  reference: string;
  doctorId: number;
  patientName: string;
  phone: string;
  date: string;
  time: string;
  room: string | null;
  status: ReservationStatus;
}

export interface ReservationsListResponse {
  reservations: Reservation[];
}

export interface ReservationMutationResponse {
  reservation: Reservation;
}

export interface ListReservationsParams {
  branchId: number;
  date?: string;
  doctorId?: number;
  status?: ReservationStatus;
}

export interface CreateReservationPayload {
  branchId: number;
  doctorId: number;
  patientName: string;
  phone: string;
  date: string;
  time: string;
  room?: string | null;
}

export interface UpdateReservationStatusPayload {
  branchId: number;
  status: ReservationStatus;
}

export interface UpdateReservationDetailsPayload {
  branchId: number;
  patientName?: string;
  phone?: string;
  date?: string;
  time?: string;
  room?: string | null;
}

export type PatientSource = "doctor_referral" | "clinic" | "vezeeta";

export type PaymentMethod = "cash" | "card" | "insurance" | "bank_transfer";

export type BillableReservationStatus = "booked" | "completed" | "no_show";

export interface Transaction {
  id: number;
  reference: string;
  branchId: number;
  doctorId: number;
  reservationId: number | null;
  businessDate: string;
  amount: number;
  clinicAmount: number;
  platformAmount: number;
  doctorAmount: number;
  clinicRateBp: number;
  platformRateBp: number;
  doctorRateBp: number;
  patientSource: PatientSource;
  paymentMethod: PaymentMethod;
  createdAt: string;
  reservationStatus: BillableReservationStatus | null;
  reservationDate: string | null;
}

export interface CreateTransactionResponse {
  transaction: Transaction;
}

export interface CreateTransactionPayload {
  branchId: number;
  idempotencyKey: string;
  doctorId: number;
  reservationId: number | null;
  amount: number;
  patientSource: PatientSource;
  clinicRateBp: number;
  platformRateBp: number;
  paymentMethod: PaymentMethod;
  confirmDuplicate?: boolean;
}

export interface BillingLimits {
  maxTransactionAmountEgp: number;
}

export interface BillingLimitsResponse {
  limits: BillingLimits;
}

export interface VoidedTransaction {
  id: number;
  reference: string;
  voidedAt: string;
}

export interface VoidTransactionResponse {
  transaction: VoidedTransaction;
}

export interface ReceptionistTransactionListItem {
  id: number;
  reference: string;
  branchId: number;
  doctorId: number;
  reservationId: number | null;
  reservationReference: string | null;
  businessDate: string;
  amount: number;
  clinicAmount: number;
  platformAmount: number;
  doctorAmount: number;
  clinicRateBp: number;
  platformRateBp: number;
  doctorRateBp: number;
  patientSource: PatientSource;
  paymentMethod: PaymentMethod;
  createdAt: string;
  voided: boolean;
  voidedAt: string | null;
}

export interface ManagerTransactionListItem
  extends ReceptionistTransactionListItem {
  voidReason: string | null;
}

export type TransactionListItem =
  | ReceptionistTransactionListItem
  | ManagerTransactionListItem;

export interface PaymentMethodSummary {
  billCount: number;
  totalAmount: number;
  clinicAmount: number;
  platformAmount: number;
  doctorAmount: number;
}

export interface DoctorAmountByMethod {
  cash: number;
  card: number;
  insurance: number;
  bank_transfer: number;
}

export interface DoctorSummary {
  doctorId: number;
  doctorName: string;
  billCount: number;
  totalAmount: number;
  doctorAmount: number;
  doctorAmountByMethod: DoctorAmountByMethod;
}

export interface TransactionsSummaryAppliedFilters {
  doctorId: number | null;
  paymentMethod: PaymentMethod | null;
}

export interface TransactionsSummary {
  billCount: number;
  totalAmount: number;
  clinicAmount: number;
  platformAmount: number;
  doctorAmount: number;
  voidedCount: number;
  voidedAmount: number;
  byPaymentMethod: {
    cash: PaymentMethodSummary;
    card: PaymentMethodSummary;
    insurance: PaymentMethodSummary;
    bank_transfer: PaymentMethodSummary;
  };
  byDoctor: DoctorSummary[];
  appliedFilters: TransactionsSummaryAppliedFilters;
}

export interface ListTransactionsParams {
  branchId: number;
  date?: string;
  fromDate?: string;
  toDate?: string;
  doctorId?: number;
  paymentMethod?: PaymentMethod;
  includeVoided?: boolean;
  limit?: number;
  beforeId?: number;
}

export interface TransactionsDateWindow {
  earliestDate: string | null;
  latestDate: string;
}

export interface ListTransactionsResponse {
  transactions: TransactionListItem[];
  nextBeforeId: number | null;
  summary: TransactionsSummary;
  dateWindow: TransactionsDateWindow;
}

export type PayoutMethod = "cash" | "bank_transfer";

export interface DoctorPayoutBalance {
  doctorId: number;
  doctorName: string;
  active: boolean;
  owedAmount: number;
  paidAmount: number;
  outstandingAmount: number;
}

export interface Payout {
  id: number;
  reference: string;
  doctorId: number;
  forDate: string;
  amount: number;
  method: PayoutMethod;
  createdAt: string;
}

export interface ReceptionistPayoutListItem {
  id: number;
  reference: string;
  doctorId: number;
  doctorName: string;
  doctorActive: boolean;
  forDate: string;
  amount: number;
  method: PayoutMethod;
  createdAt: string;
  reversed: boolean;
  reversedAt: string | null;
}

export interface ManagerPayoutListItem extends ReceptionistPayoutListItem {
  reversalReason: string | null;
}

export type PayoutListItem =
  | ReceptionistPayoutListItem
  | ManagerPayoutListItem;

export type PayoutsDateWindow = TransactionsDateWindow;

export interface ListPayoutsParams {
  branchId: number;
  date?: string;
}

export interface ListPayoutsResponse {
  balances: DoctorPayoutBalance[];
  payouts: PayoutListItem[];
  dateWindow: PayoutsDateWindow;
}

export interface CreatePayoutPayload {
  branchId: number;
  idempotencyKey: string;
  doctorId: number;
  forDate: string;
  amount: number;
  method: PayoutMethod;
}

export interface CreatePayoutResponse {
  payout: Payout;
}

export interface ReversePayoutPayload {
  branchId: number;
  reason: string;
}

export interface ReversedPayout {
  id: number;
  reference: string;
  reversedAt: string;
}

export interface ReversePayoutResponse {
  payout: ReversedPayout;
}

export interface RevenueAmountBreakdown {
  billCount: number;
  totalAmount: number;
  clinicAmount: number;
  platformAmount: number;
  doctorAmount: number;
}

export type RevenueReportPeriod =
  | {
      fromDate: string;
      toDate: string;
      scope: "branch";
      branchId: number;
    }
  | {
      fromDate: string;
      toDate: string;
      scope: "all";
      branchId: null;
    };

export interface RevenueReportTotals extends RevenueAmountBreakdown {
  voidedCount: number;
  voidedAmount: number;
}

export interface RevenueReportBranchRow extends RevenueAmountBreakdown {
  branchId: number;
  branchCode: string;
  branchName: string;
}

export interface RevenueReportDayRow extends RevenueAmountBreakdown {
  date: string;
}

export type RevenueReportByPaymentMethod = Record<
  PaymentMethod,
  RevenueAmountBreakdown
>;

export type RevenueReportByPatientSource = Record<
  PatientSource,
  RevenueAmountBreakdown
>;

export interface RevenueReportDoctorRow extends RevenueAmountBreakdown {
  branchId: number;
  branchCode: string;
  doctorId: number;
  doctorName: string;
  doctorActive: boolean;
}

export interface RevenueReportResponse {
  period: RevenueReportPeriod;
  totals: RevenueReportTotals;
  byBranch: RevenueReportBranchRow[];
  byDay: RevenueReportDayRow[];
  byPaymentMethod: RevenueReportByPaymentMethod;
  byPatientSource: RevenueReportByPatientSource;
  byDoctor: RevenueReportDoctorRow[];
}

export type PayoutBalancesReportPeriod = RevenueReportPeriod;

export interface PayoutBalanceAmountTotals {
  owedAmount: number;
  paidAmount: number;
  outstandingAmount: number;
  overpaidAmount: number;
}

export type PayoutBalancesReportTotals = PayoutBalanceAmountTotals;

export interface PayoutBalancesReportBranchRow
  extends PayoutBalanceAmountTotals {
  branchId: number;
  branchCode: string;
  branchName: string;
}

export interface PayoutBalancesReportDateRow {
  date: string;
  owedAmount: number;
  paidAmount: number;
  balanceAmount: number;
}

export interface PayoutBalancesReportDoctorRow
  extends PayoutBalanceAmountTotals {
  branchId: number;
  branchCode: string;
  doctorId: number;
  doctorName: string;
  doctorActive: boolean;
  openDateCount: number;
  oldestOpenDate: string | null;
  dates: PayoutBalancesReportDateRow[];
}

export interface PayoutBalancesReportResponse {
  period: PayoutBalancesReportPeriod;
  totals: PayoutBalancesReportTotals;
  byBranch: PayoutBalancesReportBranchRow[];
  byDoctor: PayoutBalancesReportDoctorRow[];
}
