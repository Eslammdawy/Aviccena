import { apiRequest } from "./client";
import type {
  CreateUserPayload,
  ManagedUser,
  UpdateUserPayload,
  UserDetailResponse,
  UserMutationResponse,
  UsersListResponse,
  UserWithTempPasswordResponse,
} from "./types";

export async function listUsers(signal?: AbortSignal): Promise<ManagedUser[]> {
  const response = await apiRequest<UsersListResponse>("/api/users", {
    method: "GET",
    signal,
  });
  return response.users;
}

export async function getUserForEdit(
  userId: number,
  signal?: AbortSignal,
): Promise<UserDetailResponse> {
  return await apiRequest<UserDetailResponse>(`/api/users/${userId}`, {
    method: "GET",
    signal,
  });
}

export async function createUserRequest(
  payload: CreateUserPayload,
  signal?: AbortSignal,
): Promise<UserWithTempPasswordResponse> {
  return await apiRequest<UserWithTempPasswordResponse>("/api/users", {
    method: "POST",
    body: payload,
    signal,
  });
}

export async function updateUserRequest(
  userId: number,
  payload: UpdateUserPayload,
  signal?: AbortSignal,
): Promise<ManagedUser> {
  const response = await apiRequest<UserMutationResponse>(
    `/api/users/${userId}`,
    {
      method: "PATCH",
      body: payload,
      signal,
    },
  );
  return response.user;
}

export async function resetUserPasswordRequest(
  userId: number,
  signal?: AbortSignal,
): Promise<UserWithTempPasswordResponse> {
  return await apiRequest<UserWithTempPasswordResponse>(
    `/api/users/${userId}/reset-password`,
    {
      method: "POST",
      body: {},
      signal,
    },
  );
}

export async function deactivateUserRequest(
  userId: number,
  signal?: AbortSignal,
): Promise<ManagedUser> {
  const response = await apiRequest<UserMutationResponse>(
    `/api/users/${userId}/deactivate`,
    {
      method: "POST",
      body: {},
      signal,
    },
  );
  return response.user;
}

export async function reactivateUserRequest(
  userId: number,
  signal?: AbortSignal,
): Promise<UserWithTempPasswordResponse> {
  return await apiRequest<UserWithTempPasswordResponse>(
    `/api/users/${userId}/reactivate`,
    {
      method: "POST",
      body: {},
      signal,
    },
  );
}
