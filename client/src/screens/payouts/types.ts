import type {
  DoctorPayoutBalance,
  PayoutListItem,
  PayoutsDateWindow,
} from "../../api/types";

export type CashContextStatus = "idle" | "loading" | "loaded" | "error";

export interface PayoutsWorkspaceState {
  selectedDate: string;
  requestSeq: number;
  loadedDate: string | null;
  balances: DoctorPayoutBalance[];
  payouts: PayoutListItem[];
  dateWindow: PayoutsDateWindow | null;
  cashStatus: CashContextStatus;
  cashAmount: number | null;
  cashLoadedDate: string | null;
}

export interface PayoutTotals {
  doctorsShares: number;
  paid: number;
  outstanding: number;
  overpaid: number;
}

/**
 * Computes daily totals from server-returned doctor balances.
 * Negative doctor balances count as 0 toward `outstanding` so one doctor's
 * overpayment never hides another's debt, and are summed separately into `overpaid`.
 */
export function computePayoutTotals(
  balances: readonly DoctorPayoutBalance[],
): PayoutTotals {
  let doctorsShares = 0;
  let paid = 0;
  let outstanding = 0;
  let overpaid = 0;

  for (const balance of balances) {
    doctorsShares += balance.owedAmount;
    paid += balance.paidAmount;
    if (balance.outstandingAmount > 0) {
      outstanding += balance.outstandingAmount;
    } else if (balance.outstandingAmount < 0) {
      overpaid += -balance.outstandingAmount;
    }
  }

  return {
    doctorsShares,
    paid,
    outstanding,
    overpaid,
  };
}
