import type Database from "better-sqlite3";
import { Router } from "express";
import {
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
} from "../config/env.js";
import { writeAuditLog } from "../db/audit.js";
import {
  generateTransactionReference,
  insertTransaction,
} from "../db/bills.js";
import { runImmediateTransaction } from "../db/transactions.js";
import {
  AUTH_DENIAL_MESSAGES,
  requireBranchAccess,
  requireRole,
} from "../middleware/auth.js";
import { AppError, createAuthDenialError } from "../middleware/errorHandler.js";
import { emptyQuerySchema } from "../schemas/domain.js";
import {
  createTransactionRequestSchema,
  serializeTransaction,
  type BillableReservationStatus,
  type CreateTransactionRequest,
  type CreateTransactionResponse,
  type PatientSource,
  type PaymentMethod,
  type SerializableTransactionReservationRow,
  type SerializableTransactionRow,
  type TransactionDto,
} from "../schemas/transactions.js";

export type {
  BillableReservationStatus,
  CreateTransactionResponse,
  PatientSource,
  PaymentMethod,
  TransactionDto,
};
export { serializeTransaction };

interface TransactionIdempotencyRow extends SerializableTransactionRow {
  readonly created_by: number;
}

interface ReservationLookupRow extends SerializableTransactionReservationRow {
  readonly id: number;
  readonly branch_id: number;
  readonly doctor_id: number;
}

export interface TransactionsRouterDeps {
  db: Database.Database;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
  maxTransactionAmountEgp?: number;
  insertTransactionFn?: typeof insertTransaction;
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

  return null;
}

export function createTransactionsRouter(deps: TransactionsRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;
  const insertTransactionFn = deps.insertTransactionFn ?? insertTransaction;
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

  return router;
}
