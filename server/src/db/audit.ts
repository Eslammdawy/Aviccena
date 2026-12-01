import type Database from "better-sqlite3";
import { z } from "zod";
import { formatCairoIsoTimestamp } from "../utils/time.js";

const userCreatedDetailsSchema = z
  .object({
    source: z.enum(["cli:create-manager", "api"]),
    username: z.string().trim().min(1),
    role: z.enum(["manager", "receptionist"]),
    must_change_password: z.boolean(),
  })
  .strict();

const AUDIT_ACTION_SPECS = {
  "user.created": {
    entity: "user",
    detailsSchema: userCreatedDetailsSchema,
  },
} as const;

export type AuditAction = keyof typeof AUDIT_ACTION_SPECS;

export type AuditDetailsByAction = {
  "user.created": z.infer<typeof userCreatedDetailsSchema>;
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
 * tokens, full names, or patient PII).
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
