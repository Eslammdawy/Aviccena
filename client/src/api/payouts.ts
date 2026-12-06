import { apiRequest } from "./client";
import type {
  CreatePayoutPayload,
  CreatePayoutResponse,
  ListPayoutsParams,
  ListPayoutsResponse,
  Payout,
  ReversePayoutPayload,
  ReversePayoutResponse,
  ReversedPayout,
} from "./types";

export const CREATE_PAYOUT_TIMEOUT_MS = 30_000;
export const REVERSE_PAYOUT_TIMEOUT_MS = 30_000;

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

export async function createPayoutRequest(
  payload: CreatePayoutPayload,
  signal?: AbortSignal,
): Promise<Payout> {
  const response = await apiRequest<CreatePayoutResponse>("/api/payouts", {
    method: "POST",
    body: payload,
    signal,
    scopedBranchId: payload.branchId,
    timeoutMs: CREATE_PAYOUT_TIMEOUT_MS,
  });
  return response.payout;
}

/**
 * `POST /api/payouts/:id/reverse`. The reason travels only in the JSON body,
 * never in the URL.
 */
export async function reversePayoutRequest(
  payoutId: number,
  payload: ReversePayoutPayload,
  signal?: AbortSignal,
): Promise<ReversedPayout> {
  const response = await apiRequest<ReversePayoutResponse>(
    `/api/payouts/${encodeURIComponent(String(payoutId))}/reverse`,
    {
      method: "POST",
      body: { branchId: payload.branchId, reason: payload.reason },
      signal,
      scopedBranchId: payload.branchId,
      timeoutMs: REVERSE_PAYOUT_TIMEOUT_MS,
    },
  );
  return response.payout;
}
