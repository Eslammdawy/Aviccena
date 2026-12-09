import { apiRequest } from "./client";
import type {
  CreateDoctorPayload,
  Doctor,
  DoctorMutationResponse,
  DoctorsListResponse,
  UpdateDoctorPayload,
} from "./types";

export interface ListDoctorsParams {
  branchId: number;
  includeInactive?: boolean;
}

export async function listDoctors(
  params: ListDoctorsParams,
  signal?: AbortSignal,
): Promise<Doctor[]> {
  const query = new URLSearchParams();
  query.set("branchId", String(params.branchId));
  if (params.includeInactive === true) {
    query.set("includeInactive", "true");
  }

  const response = await apiRequest<DoctorsListResponse>(
    `/api/doctors?${query.toString()}`,
    {
      method: "GET",
      signal,
      scopedBranchId: params.branchId,
    },
  );
  return response.doctors;
}

export async function createDoctorRequest(
  payload: CreateDoctorPayload,
  signal?: AbortSignal,
): Promise<Doctor> {
  const response = await apiRequest<DoctorMutationResponse>("/api/doctors", {
    method: "POST",
    body: payload,
    signal,
    scopedBranchId: payload.branchId,
  });
  return response.doctor;
}

export async function updateDoctorRequest(
  doctorId: number,
  payload: UpdateDoctorPayload,
  signal?: AbortSignal,
): Promise<Doctor> {
  const response = await apiRequest<DoctorMutationResponse>(
    `/api/doctors/${doctorId}`,
    {
      method: "PATCH",
      body: payload,
      signal,
      scopedBranchId: payload.branchId,
    },
  );
  return response.doctor;
}
