import type Database from "better-sqlite3";
import { getCairoInstant } from "../utils/time.js";
import { getActiveImmediateTransactionToken } from "./transactions.js";

const GENERATED_RESERVATION_REFERENCE_BRAND: unique symbol = Symbol(
  "GeneratedReservationReference",
);

const ASCII_UPPERCASE_ALNUM_REGEX = /^[A-Z0-9]{2,10}$/;

const ALLOWED_INSERT_FIELDS = new Set<string>([
  "branchId",
  "doctorId",
  "patientName",
  "phone",
  "date",
  "time",
  "room",
  "createdBy",
]);

/**
 * Opaque, single-use reservation reference payload created inside `runImmediateTransaction`.
 */
export interface GeneratedReservationReference {
  readonly [GENERATED_RESERVATION_REFERENCE_BRAND]: true;
  readonly reference: string;
  readonly createdAt: string;
  readonly year: number;
  readonly number: number;
}

export interface GenerateReservationReferenceOptions {
  readonly branchId: number;
  readonly now?: () => Date;
}

export interface InsertReservationFields {
  readonly branchId: number;
  readonly doctorId: number;
  readonly patientName: string;
  readonly phone: string;
  readonly date: string;
  readonly time: string;
  readonly room?: string | null;
  readonly createdBy: number;
}

export interface InsertedReservationResult {
  readonly id: number;
  readonly reference: string;
}

interface GeneratedRefMetadata {
  readonly db: Database.Database;
  readonly txToken: symbol;
  readonly branchId: number;
}

const generatedRefMetadata = new WeakMap<
  GeneratedReservationReference,
  GeneratedRefMetadata
>();
const usedGeneratedRefs = new WeakSet<GeneratedReservationReference>();

/**
 * Uppercases ASCII alphanumeric characters only (`a-z` -> `A-Z`, `A-Z0-9` unchanged)
 * and returns `null` if any character is outside ASCII alphanumeric or length is not 2..10.
 */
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
 * Generates the next reservation reference `{CODE}-YYYY-NNNN` for `branchId`
 * using the `counters` table and the `Africa/Cairo` year of the current instant.
 *
 * Must ONLY be called inside `runImmediateTransaction(db, ...)` so the write lock
 * is already held, preventing duplicate numbers and rolling back the counter on failure.
 */
export function generateReservationReference(
  db: Database.Database,
  options: GenerateReservationReferenceOptions,
): GeneratedReservationReference {
  const txToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || txToken === undefined) {
    throw new Error(
      "generateReservationReference must be called inside runImmediateTransaction",
    );
  }

  const { branchId } = options;
  if (!Number.isSafeInteger(branchId) || branchId <= 0) {
    throw new Error("Invalid branchId for reservation reference generation");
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
    throw new Error("Branch not found for reservation reference generation");
  }

  const normalizedCode = toAsciiUppercaseAlnum(branchRow.code);
  if (normalizedCode === null) {
    throw new Error("Branch code is invalid for reservation reference generation");
  }

  const counterRow = db
    .prepare(
      `INSERT INTO counters (branch_id, entity, year, last_number)
       VALUES (?, 'reservation', ?, 1)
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
    throw new Error("Failed to increment reservation counter");
  }

  const nextNumber = counterRow.last_number;
  const paddedNumber = String(nextNumber).padStart(4, "0");
  const reference = `${normalizedCode}-${instant.year}-${paddedNumber}`;

  const generated: GeneratedReservationReference = Object.freeze({
    [GENERATED_RESERVATION_REFERENCE_BRAND]: true as const,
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
 * Low-level DB helper that inserts a `booked` reservation using an opaque,
 * single-use `GeneratedReservationReference` created in the same `runImmediateTransaction`.
 *
 * Note: This helper relies on SQLite schema constraints/triggers and does NOT validate
 * patient names, phone formats, or `doctors.active = 1`; Step 3.3 HTTP routes must
 * validate those before calling `insertReservation`.
 */
export function insertReservation(
  db: Database.Database,
  generatedRef: GeneratedReservationReference,
  fields: InsertReservationFields,
): InsertedReservationResult {
  const activeTxToken = getActiveImmediateTransactionToken(db);
  if (!db.inTransaction || activeTxToken === undefined) {
    throw new Error(
      "insertReservation must be called inside runImmediateTransaction",
    );
  }

  if (typeof generatedRef !== "object" || generatedRef === null) {
    throw new Error(
      "Invalid generated reservation reference: must be created by generateReservationReference",
    );
  }

  const meta = generatedRefMetadata.get(generatedRef);
  if (meta === undefined) {
    throw new Error(
      "Invalid generated reservation reference: must be created by generateReservationReference",
    );
  }

  if (usedGeneratedRefs.has(generatedRef)) {
    throw new Error("Generated reservation reference has already been used");
  }

  if (meta.db !== db || meta.txToken !== activeTxToken) {
    throw new Error(
      "Generated reservation reference does not belong to the active transaction",
    );
  }

  if (!isPlainRecord(fields)) {
    throw new Error("Reservation fields must be a plain object");
  }

  for (const key of Object.keys(fields)) {
    if (!ALLOWED_INSERT_FIELDS.has(key)) {
      throw new Error(`insertReservation does not accept field "${key}"`);
    }
  }

  if (fields.branchId !== meta.branchId) {
    throw new Error(
      "Generated reservation reference branchId does not match reservation branchId",
    );
  }

  usedGeneratedRefs.add(generatedRef);

  const info = db
    .prepare(
      `INSERT INTO reservations (
         reference,
         branch_id,
         doctor_id,
         patient_name,
         phone,
         date,
         time,
         room,
         status,
         created_by,
         created_at,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`,
    )
    .run(
      generatedRef.reference,
      fields.branchId,
      fields.doctorId,
      fields.patientName,
      fields.phone,
      fields.date,
      fields.time,
      fields.room ?? null,
      fields.createdBy,
      generatedRef.createdAt,
      generatedRef.createdAt,
    );

  return {
    id: Number(info.lastInsertRowid),
    reference: generatedRef.reference,
  };
}
