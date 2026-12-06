import { apiRequest } from "./client";
import type { ListPayoutsParams, ListPayoutsResponse } from "./types";

export async function listPayouts(
  params: ListPayoutsParams,
  signal?: AbortSignal,
): Promise<ListPayoutsResponse> {
  const query = new URLSearchParams();
  query.set("branchId", String(params.branchId));

  if (params.date !== undefined) {
    query.set("date", params.date);
  }

  return await apiRequest<ListPayoutsResponse>(
    `/api/payouts?${query.toString()}`,
    {
      method: "GET",
      signal,
      scopedBranchId: params.branchId,
    },
  );
}
