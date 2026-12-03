export type UserRole = "receptionist" | "manager";

export interface AuthBranch {
  id: number;
  code: string;
  name: string;
}

export interface AuthenticatedUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId: number | null;
  mustChangePassword: boolean;
  branches: AuthBranch[];
}

export interface AuthUserResponse {
  user: AuthenticatedUser;
}

export interface BranchesResponse {
  branches: AuthBranch[];
  defaultBranchId: number | null;
}

export interface HealthResponse {
  status?: unknown;
  database?: unknown;
}

export interface StructuredErrorPayload {
  error?: {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  };
}
