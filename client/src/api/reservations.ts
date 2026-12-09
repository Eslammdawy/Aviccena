import { apiRequest } from "./client";
import type {
  CreateReservationPayload,
  ListReservationsParams,
  Reservation,
  ReservationMutationResponse,
  ReservationsListResponse,
  UpdateReservationDetailsPayload,
  UpdateReservationStatusPayload,
} from "./types";

export async function listReservations(
  params: ListReservationsParams,
  signal?: AbortSignal,
): Promise<Reservation[]> {
  const query = new URLSearchParams();
  query.set("branchId", String(params.branchId));
  if (params.date !== undefined) {
    query.set("date", params.date);
  }
  if (params.doctorId !== undefined) {
    query.set("doctorId", String(params.doctorId));
  }
  if (params.status !== undefined) {
    query.set("status", params.status);
  }

  const response = await apiRequest<ReservationsListResponse>(
    `/api/reservations?${query.toString()}`,
    {
      method: "GET",
      signal,
      scopedBranchId: params.branchId,
    },
  );
  return response.reservations;
}

export async function createReservationRequest(
  payload: CreateReservationPayload,
  signal?: AbortSignal,
): Promise<Reservation> {
  const response = await apiRequest<ReservationMutationResponse>(
    "/api/reservations",
    {
      method: "POST",
      body: payload,
      signal,
      scopedBranchId: payload.branchId,
    },
  );
  return response.reservation;
}

export async function updateReservationStatusRequest(
  reservationId: number,
  payload: UpdateReservationStatusPayload,
  signal?: AbortSignal,
): Promise<Reservation> {
  const response = await apiRequest<ReservationMutationResponse>(
    `/api/reservations/${reservationId}`,
    {
      method: "PATCH",
      body: payload,
      signal,
      scopedBranchId: payload.branchId,
    },
  );
  return response.reservation;
}

export async function updateReservationDetailsRequest(
  reservationId: number,
  payload: UpdateReservationDetailsPayload,
  signal?: AbortSignal,
): Promise<Reservation> {
  const response = await apiRequest<ReservationMutationResponse>(
    `/api/reservations/${reservationId}`,
    {
      method: "PATCH",
      body: payload,
      signal,
      scopedBranchId: payload.branchId,
    },
  );
  return response.reservation;
}
