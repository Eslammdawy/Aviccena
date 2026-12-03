import { apiRequest } from "./client";
import type {
  AuthenticatedUser,
  AuthUserResponse,
  BranchesResponse,
  HealthResponse,
} from "./types";

export interface LoginPayload {
  username: string;
  password: string;
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}

export async function getCurrentUser(
  signal?: AbortSignal,
): Promise<AuthenticatedUser> {
  const response = await apiRequest<AuthUserResponse>("/api/auth/me", {
    method: "GET",
    signal,
  });
  return response.user;
}

export async function loginRequest(
  payload: LoginPayload,
  signal?: AbortSignal,
): Promise<AuthenticatedUser> {
  const response = await apiRequest<AuthUserResponse>("/api/auth/login", {
    method: "POST",
    body: payload,
    signal,
    skipAuthHandling: true,
  });
  return response.user;
}

export async function logoutRequest(signal?: AbortSignal): Promise<void> {
  await apiRequest<{ ok: boolean }>("/api/auth/logout", {
    method: "POST",
    signal,
    skipAuthHandling: true,
  });
}

export async function changePasswordRequest(
  payload: ChangePasswordPayload,
  signal?: AbortSignal,
): Promise<AuthenticatedUser> {
  const response = await apiRequest<AuthUserResponse>(
    "/api/auth/change-password",
    {
      method: "POST",
      body: payload,
      signal,
    },
  );
  return response.user;
}

export async function getBranches(
  signal?: AbortSignal,
): Promise<BranchesResponse> {
  return await apiRequest<BranchesResponse>("/api/branches", {
    method: "GET",
    signal,
  });
}

export async function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return await apiRequest<HealthResponse>("/api/health", {
    method: "GET",
    signal,
    skipAuthHandling: true,
  });
}
