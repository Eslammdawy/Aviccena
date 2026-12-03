import type Database from "better-sqlite3";
import { calculateSplit, type PatientSource } from "../domain/split.js";
import type { PaymentMethod } from "../schemas/transactions.js";
import { getCairoInstant } from "../utils/time.js";
import { getActiveImmediateTransactionToken } from "./transactions.js";

const GENERATED_TRANSACTION_REFERENCE_BRAND: unique symbol = Symbol(
  "GeneratedTransactionReference",
);

const ASCII_UPPERCASE_ALNUM_REGEX = /^[A-Z0-9]{2,10}$/;

const ALLOWED_INSERT_FIELDS = new Set<string>([
  "branchId",
  "idempotencyKey",
  "doctorId",
  "reservationId",
  "amount",
  "patientSource",
  "clinicRateBp",
  "platformRateBp",
  "paymentMethod",
  "createdBy",
]);

/**
 * Opaque, single-use transaction reference payload created inside `runImmediateTransaction`.
 */
export interface GeneratedTransactionReference {
  readonly [GENERATED_TRANSACTION_REFERENCE_BRAND]: true;
  readonly reference: string;
  readonly createdAt: string;
  readonly businessDate: string;
  readonly year: number;
  readonly number: number;
}

export interface GenerateTransactionReferenceOptions {
  readonly branchId: number;
  readonly now?: () => Date;
}

export interface InsertTransactionFields {
  readonly branchId: number;
  readonly idempotencyKey: string;
  readonly doctorId: number;
  readonly reservationId?: number | null;
  readonly amount: number;
  readonly patientSource: PatientSource;
  readonly clinicRateBp: number;
  readonly platformRateBp: number;
  readonly paymentMethod: PaymentMethod;
  readonly createdBy: number;
}

export interface InsertedTransactionResult {
  readonly id: number;
  readonly reference: string;
}

interface GeneratedRefMetadata {
  readonly db: Database.Database;
  readonly txToken: symbol;
  readonly branchId: number;
}

const generatedRefMetadata = new WeakMap<
  GeneratedTransactionReference,
  GeneratedRefMetadata
>();
const usedGeneratedRefs = new WeakSet<GeneratedTransactionReference>();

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
 * Generates the next transaction reference `{CODE}-INV-YYYY-NNNN` for `branchId`
 * using the `counters` table (`entity = 'transaction'`) and the `Africa/Cairo` year
 * of a single clock reading shared across `reference`, `createdAt`, and `businessDate`.
 *
 * Must ONLY be called inside `runImmediateTransaction(db, ...)` so the write lock
 * is already held, preventing duplicate numbers and rolling back the counter on failure.
 */
export function generateTransactionReference(
  db: Database.Database,
  options: GenerateTransactionReferenceOptions,
): GeneratedTransactionReference {
  const txToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || txToken === undefined) {
    throw new Error(
      "generateTransactionReference must be called inside runImmediateTransaction",
    );
  }

  const { branchId } = options;
  if (!Number.isSafeInteger(branchId) || branchId <= 0) {
    throw new Error("Invalid branchId for transaction reference generation");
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
    throw new Error("Branch not found for transaction reference generation");
  }

  const normalizedCode = toAsciiUppercaseAlnum(branchRow.code);
  if (normalizedCode === null) {
    throw new Error("Branch code is invalid for transaction reference generation");
  }

  const counterRow = db
    .prepare(
      `INSERT INTO counters (branch_id, entity, year, last_number)
       VALUES (?, 'transaction', ?, 1)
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
    throw new Error("Failed to increment transaction counter");
  }

  const nextNumber = counterRow.last_number;
  const paddedNumber = String(nextNumber).padStart(4, "0");
  const reference = `${normalizedCode}-INV-${instant.year}-${paddedNumber}`;

  const generated: GeneratedTransactionReference = Object.freeze({
    [GENERATED_TRANSACTION_REFERENCE_BRAND]: true as const,
    reference,
    createdAt: instant.isoTimestamp,
    businessDate: instant.date,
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
 * Inserts a new unvoided transaction using an opaque, single-use
 * `GeneratedTransactionReference` created in the same `runImmediateTransaction`,
 * computing all split rates and amounts via `calculateSplit`.
 */
export function insertTransaction(
  db: Database.Database,
  generatedRef: GeneratedTransactionReference,
  fields: InsertTransactionFields,
): InsertedTransactionResult {
  const activeTxToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || activeTxToken === undefined) {
    throw new Error(
      "insertTransaction must be called inside runImmediateTransaction",
    );
  }

  if (typeof generatedRef !== "object" || generatedRef === null) {
    throw new Error(
      "Invalid generated transaction reference: must be created by generateTransactionReference",
    );
  }

  const meta = generatedRefMetadata.get(generatedRef);
  if (meta === undefined) {
    throw new Error(
      "Invalid generated transaction reference: must be created by generateTransactionReference",
    );
  }

  if (usedGeneratedRefs.has(generatedRef)) {
    throw new Error("Generated transaction reference has already been used");
  }

  if (meta.db !== db || meta.txToken !== activeTxToken) {
    throw new Error(
      "Generated transaction reference does not belong to the active transaction",
    );
  }

  if (!isPlainRecord(fields)) {
    throw new Error("Transaction fields must be a plain object");
  }

  for (const key of Object.keys(fields)) {
    if (!ALLOWED_INSERT_FIELDS.has(key)) {
      throw new Error(`insertTransaction does not accept field "${key}"`);
    }
  }

  if (fields.branchId !== meta.branchId) {
    throw new Error(
      "Generated transaction reference branchId does not match transaction branchId",
    );
  }

  const split = calculateSplit(
    fields.amount,
    fields.patientSource,
    fields.clinicRateBp,
    fields.platformRateBp,
  );

  usedGeneratedRefs.add(generatedRef);

  const info = db
    .prepare(
      `INSERT INTO transactions (
         reference,
         idempotency_key,
         branch_id,
         reservation_id,
         doctor_id,
         business_date,
         amount,
         patient_source,
         clinic_rate_bp,
         platform_rate_bp,
         doctor_rate_bp,
         clinic_amount,
         platform_amount,
         doctor_amount,
         payment_method,
         created_by,
         created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      generatedRef.reference,
      fields.idempotencyKey,
      fields.branchId,
      fields.reservationId ?? null,
      fields.doctorId,
      generatedRef.businessDate,
      fields.amount,
      fields.patientSource,
      split.clinicRateBp,
      split.platformRateBp,
      split.doctorRateBp,
      split.clinicAmount,
      split.platformAmount,
      split.doctorAmount,
      fields.paymentMethod,
      fields.createdBy,
      generatedRef.createdAt,
    );

  return {
    id: Number(info.lastInsertRowid),
    reference: generatedRef.reference,
  };
}

export interface VoidTransactionFields {
  readonly id: number;
  readonly branchId: number;
  readonly voidedAt: string;
  readonly voidedBy: number;
  readonly voidReason: string;
}

/**
 * Sets `voided_at`, `voided_by`, and `void_reason` together on an unvoided
 * transaction inside `runImmediateTransaction`, relying on the database's
 * `transactions_before_update` trigger to enforce one-time voiding and timestamp
 * ordering.
 */
export function voidTransaction(
  db: Database.Database,
  fields: VoidTransactionFields,
): void {
  const activeTxToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || activeTxToken === undefined) {
    throw new Error(
      "voidTransaction must be called inside runImmediateTransaction",
    );
  }

  const info = db
    .prepare(
      `UPDATE transactions
       SET voided_at = ?, voided_by = ?, void_reason = ?
       WHERE id = ? AND branch_id = ?`,
    )
    .run(
      fields.voidedAt,
      fields.voidedBy,
      fields.voidReason,
      fields.id,
      fields.branchId,
    );

  if (info.changes !== 1) {
    throw new Error("Transaction not found when applying void");
  }
}
