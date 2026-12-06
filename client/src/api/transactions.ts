import { apiRequest } from "./client";
import type {
  BillingLimits,
  BillingLimitsResponse,
  CreateTransactionPayload,
  CreateTransactionResponse,
  ListTransactionsParams,
  ListTransactionsResponse,
  Transaction,
  VoidTransactionResponse,
  VoidedTransaction,
} from "./types";

export const CREATE_TRANSACTION_TIMEOUT_MS = 30_000;
export const VOID_TRANSACTION_TIMEOUT_MS = 30_000;

export async function getBillingLimits(
  signal?: AbortSignal,
): Promise<BillingLimits | null> {
  const response = await apiRequest<Partial<BillingLimitsResponse>>(
    "/api/billing/limits",
    {
      method: "GET",
      signal,
    },
  );

  const maxAmount = response?.limits?.maxTransactionAmountEgp;
  if (
    typeof maxAmount !== "number" ||
    !Number.isSafeInteger(maxAmount) ||
    maxAmount < 1
  ) {
    return null;
  }

  return { maxTransactionAmountEgp: maxAmount };
}

export async function createTransactionRequest(
  payload: CreateTransactionPayload,
  signal?: AbortSignal,
): Promise<Transaction> {
  const response = await apiRequest<CreateTransactionResponse>(
    "/api/transactions",
    {
      method: "POST",
      body: payload,
      signal,
      scopedBranchId: payload.branchId,
      timeoutMs: CREATE_TRANSACTION_TIMEOUT_MS,
    },
  );
  return response.transaction;
}

export interface VoidTransactionPayload {
  branchId: number;
  /** Sent exactly as typed; the server normalises and stores it. */
  reason: string;
}

/**
 * `POST /api/transactions/:id/void`. The reason travels only in the JSON body,
 * never in the URL.
 */
export async function voidTransactionRequest(
  transactionId: number,
  payload: VoidTransactionPayload,
  signal?: AbortSignal,
): Promise<VoidedTransaction> {
  const response = await apiRequest<VoidTransactionResponse>(
    `/api/transactions/${encodeURIComponent(String(transactionId))}/void`,
    {
      method: "POST",
      body: { branchId: payload.branchId, reason: payload.reason },
      signal,
      scopedBranchId: payload.branchId,
      timeoutMs: VOID_TRANSACTION_TIMEOUT_MS,
    },
  );
  return response.transaction;
}

export interface ListTransactionsRequestOptions {
  /**
   * When true, omits `scopedBranchId` from `apiRequest` so a `403 FORBIDDEN`
   * on a secondary context request does not reset the selected branch (401
   * handling still redirects to `/login`).
   */
  suppressBranchForbiddenReset?: boolean;
}

export async function listTransactions(
  params: ListTransactionsParams,
  signal?: AbortSignal,
  options?: ListTransactionsRequestOptions,
): Promise<ListTransactionsResponse> {
  const query = new URLSearchParams();
  query.set("branchId", String(params.branchId));

  if (params.fromDate !== undefined || params.toDate !== undefined) {
    if (params.fromDate !== undefined) {
      query.set("fromDate", params.fromDate);
    }
    if (params.toDate !== undefined) {
      query.set("toDate", params.toDate);
    }
  } else if (params.date !== undefined) {
    query.set("date", params.date);
  }

  if (params.doctorId !== undefined) {
    query.set("doctorId", String(params.doctorId));
  }
  if (params.paymentMethod !== undefined) {
    query.set("paymentMethod", params.paymentMethod);
  }
  if (params.includeVoided === true) {
    query.set("includeVoided", "true");
  }
  if (params.limit !== undefined) {
    query.set("limit", String(params.limit));
  }
  if (params.beforeId !== undefined) {
    query.set("beforeId", String(params.beforeId));
  }

  return await apiRequest<ListTransactionsResponse>(
    `/api/transactions?${query.toString()}`,
    {
      method: "GET",
      signal,
      scopedBranchId: options?.suppressBranchForbiddenReset
        ? undefined
        : params.branchId,
    },
  );
}
