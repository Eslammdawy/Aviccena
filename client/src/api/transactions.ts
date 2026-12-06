import { apiRequest } from "./client";
import type {
  ListTransactionsParams,
  ListTransactionsResponse,
} from "./types";

export async function listTransactions(
  params: ListTransactionsParams,
  signal?: AbortSignal,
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
      scopedBranchId: params.branchId,
    },
  );
}
