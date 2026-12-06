import type Database from "better-sqlite3";
import type { PayoutMethod } from "../schemas/payouts.js";
import { getCairoInstant } from "../utils/time.js";
import { getActiveImmediateTransactionToken } from "./transactions.js";

const GENERATED_PAYOUT_REFERENCE_BRAND: unique symbol = Symbol(
  "GeneratedPayoutReference",
);

const ASCII_UPPERCASE_ALNUM_REGEX = /^[A-Z0-9]{2,10}$/;

const ALLOWED_INSERT_FIELDS = new Set<string>([
  "branchId",
  "idempotencyKey",
  "doctorId",
  "forDate",
  "amount",
  "method",
  "createdBy",
]);

/**
 * Opaque, single-use payout reference payload created inside `runImmediateTransaction`.
 */
export interface GeneratedPayoutReference {
  readonly [GENERATED_PAYOUT_REFERENCE_BRAND]: true;
  readonly reference: string;
  readonly createdAt: string;
  readonly year: number;
  readonly number: number;
}

export interface GeneratePayoutReferenceOptions {
  readonly branchId: number;
  readonly now?: () => Date;
}

export interface InsertPayoutFields {
  readonly branchId: number;
  readonly idempotencyKey: string;
  readonly doctorId: number;
  readonly forDate: string;
  readonly amount: number;
  readonly method: PayoutMethod;
  readonly createdBy: number;
}

export interface InsertedPayoutResult {
  readonly id: number;
  readonly reference: string;
}

interface GeneratedRefMetadata {
  readonly db: Database.Database;
  readonly txToken: symbol;
  readonly branchId: number;
}

const generatedRefMetadata = new WeakMap<
  GeneratedPayoutReference,
  GeneratedRefMetadata
>();
const usedGeneratedRefs = new WeakSet<GeneratedPayoutReference>();

function toAsciiUppercaseAlnum(input: string): string | null {
  if (input.length < 2 || input.length > 10) {
    return null;
  }

  let normalized = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x61 && code <= 0x7a) {
      normalized += String.fromCharCode(code - 0x20);
    } else if (
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x30 && code <= 0x39)
    ) {
      normalized += input[i];
    } else {
      return null;
    }
  }

  return ASCII_UPPERCASE_ALNUM_REGEX.test(normalized) ? normalized : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Generates the next payout reference `{CODE}-PAY-YYYY-NNNN` for `branchId`
 * using the `counters` table (`entity = 'payout'`) and the `Africa/Cairo` year
 * of a single clock reading shared across `reference` and `createdAt`.
 *
 * Must ONLY be called inside `runImmediateTransaction(db, ...)` so the write lock
 * is already held, preventing duplicate numbers and rolling back the counter on failure.
 */
export function generatePayoutReference(
  db: Database.Database,
  options: GeneratePayoutReferenceOptions,
): GeneratedPayoutReference {
  const txToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || txToken === undefined) {
    throw new Error(
      "generatePayoutReference must be called inside runImmediateTransaction",
    );
  }

  const { branchId } = options;
  if (!Number.isSafeInteger(branchId) || branchId <= 0) {
    throw new Error("Invalid branchId for payout reference generation");
  }

  const now = options.now ?? (() => new Date());
  const instant = getCairoInstant(now());
  if (
    !Number.isInteger(instant.year) ||
    instant.year < 2000 ||
    instant.year > 9999
  ) {
    throw new Error("Cairo year is outside supported counter bounds (2000-9999)");
  }

  const branchRow = db
    .prepare("SELECT code FROM branches WHERE id = ?")
    .get(branchId) as { code: string } | undefined;

  if (branchRow === undefined) {
    throw new Error("Branch not found for payout reference generation");
  }

  const normalizedCode = toAsciiUppercaseAlnum(branchRow.code);
  if (normalizedCode === null) {
    throw new Error("Branch code is invalid for payout reference generation");
  }

  const counterRow = db
    .prepare(
      `INSERT INTO counters (branch_id, entity, year, last_number)
       VALUES (?, 'payout', ?, 1)
       ON CONFLICT (branch_id, entity, year)
       DO UPDATE SET last_number = counters.last_number + 1
       RETURNING last_number`,
    )
    .get(branchId, instant.year) as { last_number: number } | undefined;

  if (
    counterRow === undefined ||
    !Number.isSafeInteger(counterRow.last_number) ||
    counterRow.last_number <= 0
  ) {
    throw new Error("Failed to increment payout counter");
  }

  const nextNumber = counterRow.last_number;
  const paddedNumber = String(nextNumber).padStart(4, "0");
  const reference = `${normalizedCode}-PAY-${instant.year}-${paddedNumber}`;

  const generated: GeneratedPayoutReference = Object.freeze({
    [GENERATED_PAYOUT_REFERENCE_BRAND]: true as const,
    reference,
    createdAt: instant.isoTimestamp,
    year: instant.year,
    number: nextNumber,
  });

  generatedRefMetadata.set(generated, {
    db,
    txToken,
    branchId,
  });

  return generated;
}

/**
 * Inserts a new unreversed payout using an opaque, single-use
 * `GeneratedPayoutReference` created in the same `runImmediateTransaction`.
 */
export function insertPayout(
  db: Database.Database,
  generatedRef: GeneratedPayoutReference,
  fields: InsertPayoutFields,
): InsertedPayoutResult {
  const activeTxToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || activeTxToken === undefined) {
    throw new Error("insertPayout must be called inside runImmediateTransaction");
  }

  if (typeof generatedRef !== "object" || generatedRef === null) {
    throw new Error(
      "Invalid generated payout reference: must be created by generatePayoutReference",
    );
  }

  const meta = generatedRefMetadata.get(generatedRef);
  if (meta === undefined) {
    throw new Error(
      "Invalid generated payout reference: must be created by generatePayoutReference",
    );
  }

  if (usedGeneratedRefs.has(generatedRef)) {
    throw new Error("Generated payout reference has already been used");
  }

  if (meta.db !== db || meta.txToken !== activeTxToken) {
    throw new Error(
      "Generated payout reference does not belong to the active transaction",
    );
  }

  if (!isPlainRecord(fields)) {
    throw new Error("Payout fields must be a plain object");
  }

  for (const key of Object.keys(fields)) {
    if (!ALLOWED_INSERT_FIELDS.has(key)) {
      throw new Error(`insertPayout does not accept field "${key}"`);
    }
  }

  if (fields.branchId !== meta.branchId) {
    throw new Error(
      "Generated payout reference branchId does not match payout branchId",
    );
  }

  usedGeneratedRefs.add(generatedRef);

  const info = db
    .prepare(
      `INSERT INTO doctor_payouts (
         reference,
         idempotency_key,
         branch_id,
         doctor_id,
         for_date,
         amount,
         method,
         created_by,
         created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      generatedRef.reference,
      fields.idempotencyKey,
      fields.branchId,
      fields.doctorId,
      fields.forDate,
      fields.amount,
      fields.method,
      fields.createdBy,
      generatedRef.createdAt,
    );

  return {
    id: Number(info.lastInsertRowid),
    reference: generatedRef.reference,
  };
}

export interface ReversePayoutFields {
  readonly id: number;
  readonly branchId: number;
  readonly reversedAt: string;
  readonly reversedBy: number;
  readonly reversalReason: string;
}

/**
 * Sets `reversed_at`, `reversed_by`, and `reversal_reason` together on an unreversed
 * payout inside `runImmediateTransaction`, relying on `doctor_payouts_before_update`
 * to enforce one-time reversal and timestamp ordering.
 */
export function reversePayout(
  db: Database.Database,
  fields: ReversePayoutFields,
): void {
  const activeTxToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || activeTxToken === undefined) {
    throw new Error(
      "reversePayout must be called inside runImmediateTransaction",
    );
  }

  const info = db
    .prepare(
      `UPDATE doctor_payouts
       SET reversed_at = ?, reversed_by = ?, reversal_reason = ?
       WHERE id = ? AND branch_id = ?`,
    )
    .run(
      fields.reversedAt,
      fields.reversedBy,
      fields.reversalReason,
      fields.id,
      fields.branchId,
    );

  if (info.changes !== 1) {
    throw new Error("Payout not found when applying reversal");
  }
}
