import type Database from "better-sqlite3";
import { Router } from "express";
import type { UserRole } from "../auth/sessions.js";
import {
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
} from "../config/env.js";
import { writeAuditLog } from "../db/audit.js";
import {
  generateTransactionReference,
  insertTransaction,
  voidTransaction,
} from "../db/bills.js";
import { runImmediateTransaction } from "../db/transactions.js";
import {
  AUTH_DENIAL_MESSAGES,
  getAuthorizedRecord,
  requireBranchAccess,
  requireRecordBranchAccess,
  requireRole,
} from "../middleware/auth.js";
import { AppError, createAuthDenialError } from "../middleware/errorHandler.js";
import { emptyQuerySchema } from "../schemas/domain.js";
import {
  createTransactionRequestSchema,
  serializeTransaction,
  serializeVoidedTransaction,
  voidTransactionRequestSchema,
  type BillableReservationStatus,
  type CreateTransactionRequest,
  type CreateTransactionResponse,
  type PatientSource,
  type PaymentMethod,
  type SerializableTransactionReservationRow,
  type SerializableTransactionRow,
  type TransactionDto,
  type VoidedTransactionDto,
  type VoidTransactionResponse,
} from "../schemas/transactions.js";
import {
  getCairoInstant,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";

export type {
  BillableReservationStatus,
  CreateTransactionResponse,
  PatientSource,
  PaymentMethod,
  TransactionDto,
  VoidedTransactionDto,
  VoidTransactionResponse,
};
export { serializeTransaction, serializeVoidedTransaction };

interface TransactionIdempotencyRow extends SerializableTransactionRow {
  readonly created_by: number;
}

interface ReservationLookupRow extends SerializableTransactionReservationRow {
  readonly id: number;
  readonly branch_id: number;
  readonly doctor_id: number;
}

interface VoidTransactionRecordRow {
  readonly id: number;
  readonly reference: string;
  readonly branch_id: number;
  readonly created_at: string;
  readonly voided_at: string | null;
}

export interface TransactionsRouterDeps {
  db: Database.Database;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
  logWarn?: (line: string) => void;
  maxTransactionAmountEgp?: number;
  insertTransactionFn?: typeof insertTransaction;
  voidTransactionFn?: typeof voidTransaction;
}

function defaultLogWarn(line: string): void {
  if (process.env.NODE_ENV !== "test") {
    console.warn(line);
  }
}

const TRANSACTION_RECORD_COLUMNS_SQL =
  "id, reference, branch_id, doctor_id, reservation_id, business_date, amount, clinic_amount, platform_amount, doctor_amount, clinic_rate_bp, platform_rate_bp, doctor_rate_bp, patient_source, payment_method, created_by, created_at";

const UNIQUE_IDEMPOTENCY_KEY_REGEX =
  /UNIQUE constraint failed:\s*transactions\.idempotency_key/i;
const TRIGGER_REPLACING_TRANSACTION_REGEX =
  /Replacing existing transactions is forbidden/i;

class IdempotencyConstraintBackstopError extends Error {
  constructor(readonly originalError: unknown) {
    super("Idempotency key constraint conflict");
    this.name = "IdempotencyConstraintBackstopError";
  }
}

function createIdempotencyKeyReusedError(): AppError {
  return new AppError(
    409,
    "IDEMPOTENCY_KEY_REUSED",
    "This idempotency key has already been used with a different request",
  );
}

function isIdempotencyKeyConstraintError(
  db: Database.Database,
  err: unknown,
  idempotencyKey: string,
): boolean {
  if (!(err instanceof Error)) {
    return false;
  }

  if (UNIQUE_IDEMPOTENCY_KEY_REGEX.test(err.message)) {
    return true;
  }

  if (TRIGGER_REPLACING_TRANSACTION_REGEX.test(err.message)) {
    const existing = db
      .prepare("SELECT 1 AS ok FROM transactions WHERE idempotency_key = ?")
      .get(idempotencyKey) as { ok: number } | undefined;
    return existing !== undefined;
  }

  return false;
}

function loadTransactionByIdempotencyKey(
  db: Database.Database,
  idempotencyKey: string,
): TransactionIdempotencyRow | undefined {
  return db
    .prepare(
      `SELECT ${TRANSACTION_RECORD_COLUMNS_SQL}
       FROM transactions
       WHERE idempotency_key = ?`,
    )
    .get(idempotencyKey) as TransactionIdempotencyRow | undefined;
}

function loadTransactionByIdAndBranch(
  db: Database.Database,
  transactionId: number,
  branchId: number,
): TransactionIdempotencyRow | undefined {
  return db
    .prepare(
      `SELECT ${TRANSACTION_RECORD_COLUMNS_SQL}
       FROM transactions
       WHERE id = ? AND branch_id = ?`,
    )
    .get(transactionId, branchId) as TransactionIdempotencyRow | undefined;
}

function loadReservationRowByIdAndBranch(
  db: Database.Database,
  reservationId: number,
  branchId: number,
): ReservationLookupRow | undefined {
  return db
    .prepare(
      `SELECT id, branch_id, doctor_id, date, status
       FROM reservations
       WHERE id = ? AND branch_id = ?`,
    )
    .get(reservationId, branchId) as ReservationLookupRow | undefined;
}

function evaluateIdempotencyHit(
  db: Database.Database,
  existingRow: TransactionIdempotencyRow,
  context: {
    branchId: number;
    actorUserId: number;
    payload: CreateTransactionRequest;
  },
): { statusCode: 200; transaction: TransactionDto } {
  const { branchId, actorUserId, payload } = context;
  const matches =
    existingRow.branch_id === branchId &&
    existingRow.created_by === actorUserId &&
    existingRow.doctor_id === payload.doctorId &&
    existingRow.reservation_id === payload.reservationId &&
    existingRow.amount === payload.amount &&
    existingRow.patient_source === payload.patientSource &&
    existingRow.clinic_rate_bp === payload.clinicRateBp &&
    existingRow.platform_rate_bp === payload.platformRateBp &&
    existingRow.payment_method === payload.paymentMethod;

  if (!matches) {
    throw createIdempotencyKeyReusedError();
  }

  const reservationRow =
    existingRow.reservation_id !== null
      ? (loadReservationRowByIdAndBranch(
          db,
          existingRow.reservation_id,
          branchId,
        ) ?? null)
      : null;

  return {
    statusCode: 200,
    transaction: serializeTransaction(existingRow, reservationRow),
  };
}

/**
 * Maps SQLite transaction trigger errors to structured domain `AppError` responses
 * without leaking raw SQLite details or sensitive keys.
 */
export function mapTransactionDbError(err: unknown): AppError | null {
  if (!(err instanceof Error)) {
    return null;
  }

  if (
    /Cannot create a transaction for a cancelled reservation/i.test(err.message)
  ) {
    return new AppError(
      409,
      "RESERVATION_CANCELLED",
      "Cannot record a payment for a cancelled reservation",
    );
  }

  if (/Voided transactions cannot be modified/i.test(err.message)) {
    return new AppError(
      409,
      "ALREADY_VOIDED",
      "This transaction has already been voided",
    );
  }

  if (
    /Transaction voided_at cannot be earlier than created_at/i.test(err.message)
  ) {
    return new AppError(
      409,
      "VOID_CLOCK_CONFLICT",
      "Unable to void transaction right now. Please try again in a moment.",
    );
  }

  if (
    /Voiding a transaction requires voided_at, voided_by, and non-blank void_reason/i.test(
      err.message,
    )
  ) {
    return new AppError(400, "VALIDATION_ERROR", "Request validation failed");
  }

  return null;
}

export function createTransactionsRouter(deps: TransactionsRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;
  const logWarn = deps.logWarn ?? defaultLogWarn;
  const insertTransactionFn = deps.insertTransactionFn ?? insertTransaction;
  const voidTransactionFn = deps.voidTransactionFn ?? voidTransaction;
  const maxTransactionAmountEgp =
    deps.maxTransactionAmountEgp ?? DEFAULT_MAX_TRANSACTION_AMOUNT_EGP;

  if (
    !Number.isSafeInteger(maxTransactionAmountEgp) ||
    maxTransactionAmountEgp < 1 ||
    maxTransactionAmountEgp > MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP
  ) {
    throw new Error(
      `maxTransactionAmountEgp must be an integer between 1 and ${MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP}`,
    );
  }

  const requestSchema = createTransactionRequestSchema(maxTransactionAmountEgp);

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.post(
    "/",
    requireRole("receptionist", "manager"),
    requireBranchAccess({ source: "body", field: "branchId" }),
    (req, res, next) => {
      try {
        if (!req.auth || req.auth.branchId === undefined) {
          next(
            createAuthDenialError(
              401,
              "UNAUTHENTICATED",
              AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
            ),
          );
          return;
        }

        const parsedQuery = emptyQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          next(parsedQuery.error);
          return;
        }

        const parsedBody = requestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          next(parsedBody.error);
          return;
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const payload = parsedBody.data;

        let outcome: { statusCode: 200 | 201; transaction: TransactionDto };
        try {
          outcome = runImmediateTransaction(
            deps.db,
            (): { statusCode: 200 | 201; transaction: TransactionDto } => {
              const existingByKey = loadTransactionByIdempotencyKey(
                deps.db,
                payload.idempotencyKey,
              );
              if (existingByKey) {
                return evaluateIdempotencyHit(deps.db, existingByKey, {
                  branchId,
                  actorUserId,
                  payload,
                });
              }

              const doctorRow = deps.db
                .prepare(
                  `SELECT id, active
                   FROM doctors
                   WHERE id = ? AND branch_id = ?`,
                )
                .get(payload.doctorId, branchId) as
                | { id: number; active: number }
                | undefined;

              if (!doctorRow) {
                throw new AppError(
                  404,
                  "DOCTOR_NOT_FOUND",
                  "Doctor not found in this branch",
                );
              }

              let reservationRow: ReservationLookupRow | null = null;
              if (payload.reservationId !== null) {
                const loadedReservation = loadReservationRowByIdAndBranch(
                  deps.db,
                  payload.reservationId,
                  branchId,
                );
                if (!loadedReservation) {
                  throw createAuthDenialError(
                    404,
                    "NOT_FOUND",
                    AUTH_DENIAL_MESSAGES.NOT_FOUND,
                  );
                }

                if (loadedReservation.doctor_id !== payload.doctorId) {
                  throw new AppError(
                    400,
                    "VALIDATION_ERROR",
                    "Request validation failed",
                    {
                      formErrors: [],
                      fieldErrors: {
                        doctorId: [
                          "Selected doctor does not match the reservation",
                        ],
                      },
                    },
                  );
                }

                if (loadedReservation.status === "cancelled") {
                  throw new AppError(
                    409,
                    "RESERVATION_CANCELLED",
                    "Cannot record a payment for a cancelled reservation",
                  );
                }

                const existingBillCountRow = deps.db
                  .prepare(
                    `SELECT COUNT(*) AS count
                     FROM transactions
                     WHERE reservation_id = ? AND voided_at IS NULL`,
                  )
                  .get(loadedReservation.id) as { count: number };

                if (
                  existingBillCountRow.count > 0 &&
                  !payload.confirmDuplicate
                ) {
                  throw new AppError(
                    409,
                    "RESERVATION_ALREADY_BILLED",
                    "An active bill already exists for this reservation",
                    {
                      existingTransactionCount: existingBillCountRow.count,
                    },
                  );
                }

                reservationRow = loadedReservation;
              } else if (doctorRow.active !== 1) {
                throw new AppError(
                  409,
                  "DOCTOR_INACTIVE",
                  "Doctor is inactive and can only be billed for an existing reservation",
                );
              }

              const requestNow = now();
              const generatedRef = generateTransactionReference(deps.db, {
                branchId,
                now: () => requestNow,
              });

              let insertedId: number;
              try {
                const inserted = insertTransactionFn(deps.db, generatedRef, {
                  branchId,
                  idempotencyKey: payload.idempotencyKey,
                  doctorId: payload.doctorId,
                  reservationId: payload.reservationId,
                  amount: payload.amount,
                  patientSource: payload.patientSource,
                  clinicRateBp: payload.clinicRateBp,
                  platformRateBp: payload.platformRateBp,
                  paymentMethod: payload.paymentMethod,
                  createdBy: actorUserId,
                });
                insertedId = inserted.id;
              } catch (err) {
                if (
                  isIdempotencyKeyConstraintError(
                    deps.db,
                    err,
                    payload.idempotencyKey,
                  )
                ) {
                  throw new IdempotencyConstraintBackstopError(err);
                }
                const mapped = mapTransactionDbError(err);
                if (mapped !== null) {
                  throw mapped;
                }
                throw err;
              }

              auditWriter(
                deps.db,
                {
                  userId: actorUserId,
                  action: "transaction.created",
                  entity: "transaction",
                  entityId: String(insertedId),
                  details: {
                    branchId,
                    patientSource: payload.patientSource,
                    paymentMethod: payload.paymentMethod,
                  },
                },
                { timestamp: generatedRef.createdAt },
              );

              const createdRow = loadTransactionByIdAndBranch(
                deps.db,
                insertedId,
                branchId,
              );
              if (!createdRow) {
                throw new Error("Created transaction not found after insert");
              }

              return {
                statusCode: 201,
                transaction: serializeTransaction(createdRow, reservationRow),
              };
            },
          );
        } catch (err) {
          if (err instanceof IdempotencyConstraintBackstopError) {
            const existingAfterRollback = loadTransactionByIdempotencyKey(
              deps.db,
              payload.idempotencyKey,
            );
            if (!existingAfterRollback) {
              throw err.originalError;
            }
            outcome = evaluateIdempotencyHit(deps.db, existingAfterRollback, {
              branchId,
              actorUserId,
              payload,
            });
          } else {
            throw err;
          }
        }

        const responseBody: CreateTransactionResponse = {
          transaction: outcome.transaction,
        };
        res.status(outcome.statusCode).json(responseBody);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/:id/void",
    requireRole("manager"),
    requireBranchAccess({ source: "body", field: "branchId" }),
    requireRecordBranchAccess<VoidTransactionRecordRow>({
      db: deps.db,
      table: "transactions",
      columnsSql: "id, reference, branch_id, created_at, voided_at",
      paramName: "id",
      keyColumn: "id",
      checkBodyBranch: true,
      bodyBranchField: "branchId",
    }),
    (req, res, next) => {
      try {
        if (!req.auth || req.auth.branchId === undefined) {
          next(
            createAuthDenialError(
              401,
              "UNAUTHENTICATED",
              AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
            ),
          );
          return;
        }

        const parsedQuery = emptyQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          next(parsedQuery.error);
          return;
        }

        const parsedBody = voidTransactionRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          next(parsedBody.error);
          return;
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const transactionId =
          getAuthorizedRecord<VoidTransactionRecordRow>(res).id;
        const reason = parsedBody.data.reason;

        const responseBody = runImmediateTransaction(
          deps.db,
          (): VoidTransactionResponse => {
            const fresh = deps.db
              .prepare(
                `SELECT id, reference, branch_id, created_at, voided_at
                 FROM transactions
                 WHERE id = ? AND branch_id = ?`,
              )
              .get(transactionId, branchId) as
              | VoidTransactionRecordRow
              | undefined;

            if (!fresh) {
              throw createAuthDenialError(
                404,
                "NOT_FOUND",
                AUTH_DENIAL_MESSAGES.NOT_FOUND,
              );
            }

            const actorRow = deps.db
              .prepare(
                `SELECT role, active
                 FROM users
                 WHERE id = ?`,
              )
              .get(actorUserId) as
              | { role: UserRole; active: number }
              | undefined;

            if (!actorRow || actorRow.active !== 1) {
              throw createAuthDenialError(
                401,
                "UNAUTHENTICATED",
                AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
              );
            }

            if (actorRow.role !== "manager") {
              throw createAuthDenialError(
                403,
                "FORBIDDEN",
                AUTH_DENIAL_MESSAGES.FORBIDDEN,
              );
            }

            if (fresh.voided_at !== null) {
              throw new AppError(
                409,
                "ALREADY_VOIDED",
                "This transaction has already been voided",
              );
            }

            const voidedAt = getCairoInstant(now()).isoTimestamp;
            const voidedAtMs = parseIsoTimestampInstantMs(voidedAt);
            const createdAtMs = parseIsoTimestampInstantMs(fresh.created_at);

            if (voidedAtMs < createdAtMs) {
              const gapSeconds = Math.round((createdAtMs - voidedAtMs) / 1000);
              logWarn(`WARN code=VOID_CLOCK_CONFLICT gapSeconds=${gapSeconds}`);
              throw new AppError(
                409,
                "VOID_CLOCK_CONFLICT",
                "Unable to void transaction right now. Please try again in a moment.",
              );
            }

            try {
              voidTransactionFn(deps.db, {
                id: fresh.id,
                branchId,
                voidedAt,
                voidedBy: actorUserId,
                voidReason: reason,
              });
            } catch (err) {
              const mapped = mapTransactionDbError(err);
              if (mapped !== null) {
                if (mapped.code === "VOID_CLOCK_CONFLICT") {
                  let gapValue: number | string = "unknown";
                  if (createdAtMs > voidedAtMs) {
                    gapValue = Math.round((createdAtMs - voidedAtMs) / 1000);
                  } else {
                    const currentCreatedRow = deps.db
                      .prepare(
                        `SELECT created_at
                         FROM transactions
                         WHERE id = ? AND branch_id = ?`,
                      )
                      .get(fresh.id, branchId) as
                      | { created_at: string }
                      | undefined;
                    if (currentCreatedRow) {
                      const realCreatedMs = parseIsoTimestampInstantMs(
                        currentCreatedRow.created_at,
                      );
                      if (realCreatedMs > voidedAtMs) {
                        gapValue = Math.round(
                          (realCreatedMs - voidedAtMs) / 1000,
                        );
                      }
                    }
                  }
                  logWarn(
                    `WARN code=VOID_CLOCK_CONFLICT gapSeconds=${gapValue}`,
                  );
                }
                throw mapped;
              }
              throw err;
            }

            auditWriter(
              deps.db,
              {
                userId: actorUserId,
                action: "transaction.voided",
                entity: "transaction",
                entityId: String(fresh.id),
                details: {
                  branchId,
                },
              },
              { timestamp: voidedAt },
            );

            const updated = deps.db
              .prepare(
                `SELECT id, reference, voided_at
                 FROM transactions
                 WHERE id = ? AND branch_id = ?`,
              )
              .get(fresh.id, branchId) as
              | { id: number; reference: string; voided_at: string | null }
              | undefined;

            if (!updated || updated.voided_at === null) {
              throw new Error("Voided transaction not found after update");
            }

            return serializeVoidedTransaction({
              id: updated.id,
              reference: updated.reference,
              voided_at: updated.voided_at,
            });
          },
        );

        res.status(200).json(responseBody);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
