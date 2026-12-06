import type {
  PaymentMethod,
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
