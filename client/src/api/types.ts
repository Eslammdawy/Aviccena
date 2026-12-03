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

export interface ManagedUser {
  id: number;
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId: number | null;
  active: boolean;
  mustChangePassword: boolean;
  branches: AuthBranch[];
  createdAt: string;
  updatedAt: string;
}

export interface UserReviewState {
  preservedBranches: AuthBranch[];
  reviewVersion: string;
}

export interface UsersListResponse {
  users: ManagedUser[];
}

export interface UserDetailResponse {
  user: ManagedUser;
  review: UserReviewState;
}

export interface UserMutationResponse {
  user: ManagedUser;
}

export interface UserWithTempPasswordResponse {
  user: ManagedUser;
  temporaryPassword: string;
}

export interface CreateUserPayload {
  username: string;
  fullName: string;
  role: UserRole;
  defaultBranchId?: number | null;
  branchIds?: number[];
}

export interface UpdateUserPayload {
  fullName?: string;
  role?: UserRole;
  defaultBranchId?: number | null;
  branchIds?: number[];
  confirmMembershipReview?: boolean;
  reviewVersion?: string;
}

export interface Doctor {
  id: number;
  name: string;
  specialty: string;
  active: boolean;
}

export interface DoctorsListResponse {
  doctors: Doctor[];
}

export interface DoctorMutationResponse {
  doctor: Doctor;
}

export interface CreateDoctorPayload {
  branchId: number;
  name: string;
  specialty: string;
}

export type ReservationStatus = "booked" | "completed" | "cancelled" | "no_show";

export interface Reservation {
  id: number;
  reference: string;
  doctorId: number;
  patientName: string;
  phone: string;
  date: string;
  time: string;
  room: string | null;
  status: ReservationStatus;
}

export interface ReservationsListResponse {
  reservations: Reservation[];
}

export interface ReservationMutationResponse {
  reservation: Reservation;
}

export interface ListReservationsParams {
  branchId: number;
  date?: string;
  doctorId?: number;
  status?: ReservationStatus;
}

export interface CreateReservationPayload {
  branchId: number;
  doctorId: number;
  patientName: string;
  phone: string;
  date: string;
  time: string;
  room?: string | null;
}

export interface UpdateReservationStatusPayload {
  branchId: number;
  status: ReservationStatus;
}
