import type Database from "better-sqlite3";
import { z } from "zod";
import {
  branchIdNumberSchema,
  patientSourceSchema,
  paymentMethodSchema,
  payoutMethodSchema,
  reservationStatusSchema,
} from "../schemas/domain.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";

const userCreatedDetailsSchema = z
  .object({
    source: z.enum(["cli:create-manager", "api"]),
    username: z.string().trim().min(1),
    role: z.enum(["manager", "receptionist"]),
    must_change_password: z.boolean(),
    defaultBranchId: z.number().int().positive().nullable().optional(),
    branchIds: z.array(z.number().int().positive()).optional(),
  })
  .strict();

const userUpdatedDetailsSchema = z
  .object({
    changedFields: z.array(z.enum(["fullName", "defaultBranchId"])).min(1),
    defaultBranchId: z.number().int().positive().nullable().optional(),
    revokedSessionCount: z.number().int().nonnegative(),
  })
  .strict();

const userRoleChangedDetailsSchema = z
  .object({
    previousRole: z.enum(["manager", "receptionist"]),
    newRole: z.enum(["manager", "receptionist"]),
    defaultBranchId: z.number().int().positive().nullable(),
    confirmMembershipReview: z.literal(true).optional(),
    revokedSessionCount: z.number().int().nonnegative(),
  })
  .strict();

const userBranchesChangedDetailsSchema = z
  .object({
    defaultBranchId: z.number().int().positive().nullable(),
    addedBranchIds: z.array(z.number().int().positive()),
    removedBranchIds: z.array(z.number().int().positive()),
    revokedSessionCount: z.number().int().nonnegative(),
  })
  .strict();

const userPasswordResetDetailsSchema = z
  .object({
    revokedSessionCount: z.number().int().nonnegative(),
    mustChangePasswordSet: z.literal(true),
  })
  .strict();

const userDeactivatedDetailsSchema = z
  .object({
    revokedSessionCount: z.number().int().nonnegative(),
  })
  .strict();

const userReactivatedDetailsSchema = z
  .object({
    revokedSessionCount: z.number().int().nonnegative(),
    mustChangePasswordSet: z.literal(true),
  })
  .strict();

const authLoginSucceededDetailsSchema = z
  .object({
    sessionId: z.number().int().positive(),
    mustChangePassword: z.boolean(),
  })
  .strict();

const authLoginFailedDetailsSchema = z
  .object({
    reason: z.enum(["unknown_user", "inactive", "wrong_password"]),
  })
  .strict();

const authLoginBlockedDetailsSchema = z
  .object({
    bucket: z.enum(["ip_user", "ip", "username"]),
  })
  .strict();

const authLoggedOutDetailsSchema = z
  .object({
    sessionId: z.number().int().positive(),
  })
  .strict();

const userPasswordChangedDetailsSchema = z
  .object({
    revokedSessionCount: z.number().int().nonnegative(),
    mustChangePasswordCleared: z.boolean(),
  })
  .strict();

const authPasswordChangeFailedDetailsSchema = z
  .object({
    reason: z.enum([
      "wrong_current_password",
      "policy_rejected",
      "reused_password",
    ]),
  })
  .strict();

const authPasswordChangeBlockedDetailsSchema = z
  .object({
    bucket: z.enum(["ip_user", "ip", "user"]),
  })
  .strict();

const doctorCreatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
  })
  .strict();

const DOCTOR_UPDATED_FIELDS = ["name", "specialty"] as const;

const doctorUpdatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
    changedFields: z
      .array(z.enum(DOCTOR_UPDATED_FIELDS))
      .min(1)
      .refine((fields) => {
        const canonical = DOCTOR_UPDATED_FIELDS.filter((field) =>
          fields.includes(field),
        );
        return (
          fields.length === canonical.length &&
          fields.every((field, index) => field === canonical[index])
        );
      }, "changedFields must be unique and in canonical order ['name', 'specialty']"),
  })
  .strict();

const doctorDeactivatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
  })
  .strict();

const doctorReactivatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
  })
  .strict();

const reservationCreatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
  })
  .strict();

export const RESERVATION_UPDATED_FIELDS = [
  "patientName",
  "phone",
  "date",
  "time",
  "room",
] as const;

const reservationUpdatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
    changedFields: z
      .array(z.enum(RESERVATION_UPDATED_FIELDS))
      .min(1)
      .refine((fields) => {
        const canonical = RESERVATION_UPDATED_FIELDS.filter((field) =>
          fields.includes(field),
        );
        return (
          fields.length === canonical.length &&
          fields.every((field, index) => field === canonical[index])
        );
      }, "changedFields must be unique and in canonical order ['patientName', 'phone', 'date', 'time', 'room']"),
  })
  .strict();

const reservationStatusChangedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
    from: reservationStatusSchema,
    to: reservationStatusSchema,
  })
  .strict()
  .refine(
    (value) => value.from !== value.to,
    "Status transition audit requires distinct from and to values",
  );

const transactionCreatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
    patientSource: patientSourceSchema,
    paymentMethod: paymentMethodSchema,
  })
  .strict();

const transactionVoidedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
  })
  .strict();

const payoutCreatedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
    method: payoutMethodSchema,
  })
  .strict();

const payoutReversedDetailsSchema = z
  .object({
    branchId: branchIdNumberSchema,
  })
  .strict();

const reportExportedDetailsSchema = z.discriminatedUnion("scope", [
  z
    .object({
      report: z.enum(["bills", "payouts"]),
      scope: z.literal("branch"),
      branchId: branchIdNumberSchema,
      rowCount: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      report: z.enum(["bills", "payouts"]),
      scope: z.literal("all"),
      branchId: z.null(),
      rowCount: z.number().int().nonnegative(),
    })
    .strict(),
]);

const reportExportAbortedDetailsSchema = z.discriminatedUnion("scope", [
  z
    .object({
      report: z.enum(["bills", "payouts"]),
      scope: z.literal("branch"),
      branchId: branchIdNumberSchema,
      rowsSent: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      report: z.enum(["bills", "payouts"]),
      scope: z.literal("all"),
      branchId: z.null(),
      rowsSent: z.number().int().nonnegative(),
    })
    .strict(),
]);

const AUDIT_ACTION_SPECS = {
  "user.created": {
    entity: "user",
    detailsSchema: userCreatedDetailsSchema,
  },
  "user.updated": {
    entity: "user",
    detailsSchema: userUpdatedDetailsSchema,
  },
  "user.role_changed": {
    entity: "user",
    detailsSchema: userRoleChangedDetailsSchema,
  },
  "user.branches_changed": {
    entity: "user",
    detailsSchema: userBranchesChangedDetailsSchema,
  },
  "user.password_reset": {
    entity: "user",
    detailsSchema: userPasswordResetDetailsSchema,
  },
  "user.deactivated": {
    entity: "user",
    detailsSchema: userDeactivatedDetailsSchema,
  },
  "user.reactivated": {
    entity: "user",
    detailsSchema: userReactivatedDetailsSchema,
  },
  "auth.login_succeeded": {
    entity: "auth",
    detailsSchema: authLoginSucceededDetailsSchema,
  },
  "auth.login_failed": {
    entity: "auth",
    detailsSchema: authLoginFailedDetailsSchema,
  },
  "auth.login_blocked": {
    entity: "auth",
    detailsSchema: authLoginBlockedDetailsSchema,
  },
  "auth.logged_out": {
    entity: "auth",
    detailsSchema: authLoggedOutDetailsSchema,
  },
  "user.password_changed": {
    entity: "user",
    detailsSchema: userPasswordChangedDetailsSchema,
  },
  "auth.password_change_failed": {
    entity: "auth",
    detailsSchema: authPasswordChangeFailedDetailsSchema,
  },
  "auth.password_change_blocked": {
    entity: "auth",
    detailsSchema: authPasswordChangeBlockedDetailsSchema,
  },
  "doctor.created": {
    entity: "doctor",
    detailsSchema: doctorCreatedDetailsSchema,
  },
  "doctor.updated": {
    entity: "doctor",
    detailsSchema: doctorUpdatedDetailsSchema,
  },
  "doctor.deactivated": {
    entity: "doctor",
    detailsSchema: doctorDeactivatedDetailsSchema,
  },
  "doctor.reactivated": {
    entity: "doctor",
    detailsSchema: doctorReactivatedDetailsSchema,
  },
  "reservation.created": {
    entity: "reservation",
    detailsSchema: reservationCreatedDetailsSchema,
  },
  "reservation.updated": {
    entity: "reservation",
    detailsSchema: reservationUpdatedDetailsSchema,
  },
  "reservation.status_changed": {
    entity: "reservation",
    detailsSchema: reservationStatusChangedDetailsSchema,
  },
  "transaction.created": {
    entity: "transaction",
    detailsSchema: transactionCreatedDetailsSchema,
  },
  "transaction.voided": {
    entity: "transaction",
    detailsSchema: transactionVoidedDetailsSchema,
  },
  "payout.created": {
    entity: "payout",
    detailsSchema: payoutCreatedDetailsSchema,
  },
  "payout.reversed": {
    entity: "payout",
    detailsSchema: payoutReversedDetailsSchema,
  },
  "report.exported": {
    entity: "report",
    detailsSchema: reportExportedDetailsSchema,
  },
  "report.export_aborted": {
    entity: "report",
    detailsSchema: reportExportAbortedDetailsSchema,
  },
} as const;

export type AuditAction = keyof typeof AUDIT_ACTION_SPECS;

export type AuditDetailsByAction = {
  [K in AuditAction]: z.infer<(typeof AUDIT_ACTION_SPECS)[K]["detailsSchema"]>;
};

export interface AuditEntry<A extends AuditAction = AuditAction> {
  userId: number | null;
  action: A;
  entity: (typeof AUDIT_ACTION_SPECS)[A]["entity"];
  entityId: string | null;
  details: AuditDetailsByAction[A];
}

export interface WriteAuditLogOptions {
  timestamp?: string;
  now?: () => Date;
}

export interface TryWriteAuditLogOptions extends WriteAuditLogOptions {
  onError?: (err: unknown) => void;
  writer?: typeof writeAuditLog;
}

const entityIdSchema = z
  .string()
  .refine((val) => val.trim().length > 0 && val === val.trim(), {
    message: "Audit entityId must be a non-blank trimmed string",
  })
  .nullable();

/**
 * Shared append-only audit log writer.
 * Enforces singular entity names, `<entity>.<past_tense>` action names,
 * and strict allow-listed details schemas (never storing passwords, hashes,
 * tokens, IP addresses, full names, or patient PII).
 * Callers should invoke this inside the same database transaction as the mutation.
 */
export function writeAuditLog<A extends AuditAction>(
  db: Database.Database,
  entry: AuditEntry<A>,
  options: WriteAuditLogOptions = {},
): number {
  const spec = AUDIT_ACTION_SPECS[entry.action];
  if (entry.entity !== spec.entity) {
    throw new Error(
      `Invalid audit entity "${entry.entity}" for action "${entry.action}" (expected "${spec.entity}")`,
    );
  }

  const parsedEntityId = entityIdSchema.safeParse(entry.entityId);
  if (!parsedEntityId.success) {
    throw new Error(
      `Invalid audit entityId: ${parsedEntityId.error.issues[0]?.message ?? "invalid value"}`,
    );
  }

  const parsedDetails = spec.detailsSchema.safeParse(entry.details);
  if (!parsedDetails.success) {
    throw new Error(
      `Invalid audit details for action "${entry.action}": ${parsedDetails.error.issues.map((issue) => issue.message).join("; ")}`,
    );
  }

  const createdAt =
    options.timestamp ??
    formatCairoIsoTimestamp((options.now ?? (() => new Date()))());

  const info = db
    .prepare(
      `INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.userId,
      entry.action,
      entry.entity,
      parsedEntityId.data,
      JSON.stringify(parsedDetails.data),
      createdAt,
    );

  return Number(info.lastInsertRowid);
}

/**
 * Best-effort audit writer for failed or blocked auth attempts where an audit
 * persistence error must never alter the HTTP response or leak details.
 */
export function tryWriteAuditLog<A extends AuditAction>(
  db: Database.Database,
  entry: AuditEntry<A>,
  options: TryWriteAuditLogOptions = {},
): number | null {
  try {
    const writer = options.writer ?? writeAuditLog;
    return writer(db, entry, {
      timestamp: options.timestamp,
      now: options.now,
    });
  } catch (err) {
    options.onError?.(err);
    return null;
  }
}
