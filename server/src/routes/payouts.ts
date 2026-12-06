import type Database from "better-sqlite3";
import { Router } from "express";
import type { UserRole } from "../auth/sessions.js";
import {
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  DEFAULT_RECEPTIONIST_HISTORY_DAYS,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
} from "../config/env.js";
import { writeAuditLog } from "../db/audit.js";
import {
  generatePayoutReference,
  insertPayout,
  reversePayout,
} from "../db/payouts.js";
import { runImmediateTransaction } from "../db/transactions.js";
import {
  AUTH_DENIAL_MESSAGES,
  getAuthorizedRecord,
  requireBranchAccess,
  requireManagerOnly,
  requireRecordBranchAccess,
  requireRole,
} from "../middleware/auth.js";
import { AppError, createAuthDenialError } from "../middleware/errorHandler.js";
import { emptyQuerySchema } from "../schemas/domain.js";
import {
  createPayoutRequestSchema,
  listPayoutsQuerySchema,
  reversePayoutRequestSchema,
  serializePayout,
  serializePayoutBalance,
  serializePayoutListItem,
  serializeReversedPayout,
  type CreatePayoutRequest,
  type CreatePayoutResponse,
  type DoctorPayoutBalanceDto,
  type ListPayoutsResponse,
  type ManagerPayoutListItemDto,
  type PayoutDto,
  type PayoutListItemDto,
  type PayoutMethod,
  type PayoutsDateWindowDto,
  type ReceptionistPayoutListItemDto,
  type ReversedPayoutDto,
  type ReversePayoutResponse,
  type SerializableDoctorPayoutBalanceRow,
  type SerializablePayoutListRow,
  type SerializablePayoutRow,
} from "../schemas/payouts.js";
import {
  assertValidReceptionistHistoryDays,
  computeDateWindow,
  createFutureDateValidationError,
  isDateOutsideWindow,
  isFutureCairoDate,
} from "../utils/dateWindow.js";
import {
  formatCairoDate,
  getCairoInstant,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";

export type {
  CreatePayoutResponse,
  DoctorPayoutBalanceDto,
  ListPayoutsResponse,
  ManagerPayoutListItemDto,
  PayoutDto,
  PayoutListItemDto,
  PayoutMethod,
  PayoutsDateWindowDto,
  ReceptionistPayoutListItemDto,
  ReversedPayoutDto,
  ReversePayoutResponse,
};
export {
  serializePayout,
  serializePayoutBalance,
  serializePayoutListItem,
  serializeReversedPayout,
};

interface PayoutIdempotencyRow extends SerializablePayoutRow {
  readonly branch_id: number;
  readonly created_by: number;
}

interface ReversePayoutRecordRow {
  readonly id: number;
  readonly reference: string;
  readonly branch_id: number;
  readonly created_at: string;
  readonly reversed_at: string | null;
}

export interface PayoutsRouterDeps {
  db: Database.Database;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
  logWarn?: (line: string) => void;
  maxTransactionAmountEgp?: number;
  receptionistHistoryDays?: number;
  insertPayoutFn?: typeof insertPayout;
  reversePayoutFn?: typeof reversePayout;
}

function defaultLogWarn(line: string): void {
  if (process.env.NODE_ENV !== "test") {
    console.warn(line);
  }
}

const PAYOUT_IDEMPOTENCY_COLUMNS_SQL =
  "id, reference, branch_id, doctor_id, for_date, amount, method, created_by, created_at";

const UNIQUE_IDEMPOTENCY_KEY_REGEX =
  /UNIQUE constraint failed:\s*doctor_payouts\.idempotency_key/i;
const TRIGGER_REPLACING_PAYOUT_REGEX =
  /Replacing existing payouts is forbidden/i;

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

  if (TRIGGER_REPLACING_PAYOUT_REGEX.test(err.message)) {
    const existing = db
      .prepare("SELECT 1 AS ok FROM doctor_payouts WHERE idempotency_key = ?")
      .get(idempotencyKey) as { ok: number } | undefined;
    return existing !== undefined;
  }

  return false;
}

function loadPayoutByIdempotencyKey(
  db: Database.Database,
  idempotencyKey: string,
): PayoutIdempotencyRow | undefined {
  return db
    .prepare(
      `SELECT ${PAYOUT_IDEMPOTENCY_COLUMNS_SQL}
       FROM doctor_payouts
       WHERE idempotency_key = ?`,
    )
    .get(idempotencyKey) as PayoutIdempotencyRow | undefined;
}

function loadPayoutByIdAndBranch(
  db: Database.Database,
  payoutId: number,
  branchId: number,
): PayoutIdempotencyRow | undefined {
  return db
    .prepare(
      `SELECT ${PAYOUT_IDEMPOTENCY_COLUMNS_SQL}
       FROM doctor_payouts
       WHERE id = ? AND branch_id = ?`,
    )
    .get(payoutId, branchId) as PayoutIdempotencyRow | undefined;
}

function matchesIdempotencyPayload(
  existingRow: PayoutIdempotencyRow,
  context: {
    branchId: number;
    actorUserId: number;
    payload: CreatePayoutRequest;
  },
): boolean {
  const { branchId, actorUserId, payload } = context;
  return (
    existingRow.branch_id === branchId &&
    existingRow.created_by === actorUserId &&
    existingRow.doctor_id === payload.doctorId &&
    existingRow.for_date === payload.forDate &&
    existingRow.amount === payload.amount &&
    existingRow.method === payload.method
  );
}

function evaluateIdempotencyHit(
  existingRow: PayoutIdempotencyRow,
  context: {
    branchId: number;
    actorUserId: number;
    payload: CreatePayoutRequest;
  },
): { statusCode: 200; payout: PayoutDto } {
  if (!matchesIdempotencyPayload(existingRow, context)) {
    throw createIdempotencyKeyReusedError();
  }

  return {
    statusCode: 200,
    payout: serializePayout(existingRow),
  };
}

/**
 * Maps SQLite doctor_payouts trigger errors to structured domain `AppError`
 * responses without leaking raw SQLite details or sensitive keys.
 */
export function mapPayoutDbError(err: unknown): AppError | null {
  if (!(err instanceof Error)) {
    return null;
  }

  if (/Reversed payouts cannot be modified/i.test(err.message)) {
    return new AppError(
      409,
      "PAYOUT_ALREADY_REVERSED",
      "This payout has already been reversed",
    );
  }

  if (/Payout reversed_at cannot be earlier than created_at/i.test(err.message)) {
    return new AppError(
      409,
      "PAYOUT_CLOCK_CONFLICT",
      "Unable to reverse payout right now. Please try again in a moment.",
    );
  }

  if (
    /Reversing a payout requires reversed_at, reversed_by, and non-blank reversal_reason/i.test(
      err.message,
    )
  ) {
    return new AppError(400, "VALIDATION_ERROR", "Request validation failed");
  }

  return null;
}

export function createPayoutsRouter(deps: PayoutsRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;
  const logWarn = deps.logWarn ?? defaultLogWarn;
  const insertPayoutFn = deps.insertPayoutFn ?? insertPayout;
  const reversePayoutFn = deps.reversePayoutFn ?? reversePayout;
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

  const receptionistHistoryDays = assertValidReceptionistHistoryDays(
    deps.receptionistHistoryDays ?? DEFAULT_RECEPTIONIST_HISTORY_DAYS,
  );

  const createRequestSchema = createPayoutRequestSchema(maxTransactionAmountEgp);

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get(
    "/",
    requireRole("receptionist", "manager"),
    requireBranchAccess({ source: "query", field: "branchId" }),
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

        const parsedQuery = listPayoutsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          next(parsedQuery.error);
          return;
        }

        const query = parsedQuery.data;
        const branchId = req.auth.branchId;
        const userRole = req.auth.user.role;
        const todayCairo = formatCairoDate(now());

        if (query.date !== undefined && isFutureCairoDate(query.date, todayCairo)) {
          next(createFutureDateValidationError(["date"]));
          return;
        }

        const dateWindow = computeDateWindow(
          userRole,
          todayCairo,
          receptionistHistoryDays,
        );

        if (
          userRole === "receptionist" &&
          query.date !== undefined &&
          isDateOutsideWindow(query.date, dateWindow)
        ) {
          next(
            createAuthDenialError(
              403,
              "DATE_OUT_OF_WINDOW",
              AUTH_DENIAL_MESSAGES.DATE_OUT_OF_WINDOW,
            ),
          );
          return;
        }

        const targetDate = query.date ?? todayCairo;

        const { balanceRows, payoutRows } = deps.db.transaction(() => {
          const balanceRows = deps.db
            .prepare(
              `WITH bill_totals AS (
                 SELECT doctor_id, SUM(doctor_amount) AS owed_amount
                 FROM transactions
                 WHERE branch_id = ? AND business_date = ? AND voided_at IS NULL
                 GROUP BY doctor_id
               ),
               payout_totals AS (
                 SELECT doctor_id, SUM(amount) AS paid_amount, COUNT(*) AS active_payout_count
                 FROM doctor_payouts
                 WHERE branch_id = ? AND for_date = ? AND reversed_at IS NULL
                 GROUP BY doctor_id
               )
               SELECT
                 d.id AS doctor_id,
                 d.name AS doctor_name,
                 d.active AS active,
                 COALESCE(b.owed_amount, 0) AS owed_amount,
                 COALESCE(p.paid_amount, 0) AS paid_amount,
                 COALESCE(b.owed_amount, 0) - COALESCE(p.paid_amount, 0) AS outstanding_amount
               FROM doctors d
               LEFT JOIN bill_totals b ON b.doctor_id = d.id
               LEFT JOIN payout_totals p ON p.doctor_id = d.id
               WHERE d.branch_id = ?
                 AND (COALESCE(b.owed_amount, 0) > 0 OR COALESCE(p.active_payout_count, 0) > 0)
               ORDER BY d.name COLLATE NOCASE ASC, d.id ASC`,
            )
            .all(
              branchId,
              targetDate,
              branchId,
              targetDate,
              branchId,
            ) as SerializableDoctorPayoutBalanceRow[];

          const payoutRows = deps.db
            .prepare(
              `SELECT
                 dp.id,
                 dp.reference,
                 dp.doctor_id,
                 d.name AS doctor_name,
                 d.active AS doctor_active,
                 dp.for_date,
                 dp.amount,
                 dp.method,
                 dp.created_at,
                 dp.reversed_at,
                 dp.reversal_reason
               FROM doctor_payouts dp
               INNER JOIN doctors d
                 ON d.id = dp.doctor_id AND d.branch_id = dp.branch_id
               WHERE dp.branch_id = ? AND dp.for_date = ?
               ORDER BY dp.id DESC`,
            )
            .all(branchId, targetDate) as SerializablePayoutListRow[];

          return { balanceRows, payoutRows };
        })();

        const includeReversalReason = userRole === "manager";
        const balances = balanceRows.map((row) => serializePayoutBalance(row));
        const payouts = payoutRows.map((row) =>
          serializePayoutListItem(row, { includeReversalReason }),
        );

        const responseBody: ListPayoutsResponse = {
          balances,
          payouts,
          dateWindow,
        };
        res.status(200).json(responseBody);
      } catch (err) {
        next(err);
      }
    },
  );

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

        const parsedBody = createRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          const hasAmountTooBigError = parsedBody.error.issues.some(
            (issue) =>
              issue.path.length === 1 &&
              issue.path[0] === "amount" &&
              issue.code === "too_big",
          );
          if (hasAmountTooBigError) {
            next(
              new AppError(
                400,
                "VALIDATION_ERROR",
                "Request validation failed",
                {
                  ...parsedBody.error.flatten(),
                  maxAmountEgp: maxTransactionAmountEgp,
                },
              ),
            );
            return;
          }
          next(parsedBody.error);
          return;
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const userRole = req.auth.user.role;
        const payload = parsedBody.data;
        const todayCairo = formatCairoDate(now());

        // 1. Future forDate -> 400 VALIDATION_ERROR before any DB lock.
        if (isFutureCairoDate(payload.forDate, todayCairo)) {
          next(createFutureDateValidationError(["forDate"]));
          return;
        }

        const dateWindow = computeDateWindow(
          userRole,
          todayCairo,
          receptionistHistoryDays,
        );

        // 2. Receptionist out-of-window: read-only replay lookup (no transaction, no lock, no write).
        if (
          userRole === "receptionist" &&
          isDateOutsideWindow(payload.forDate, dateWindow)
        ) {
          const existingOutOfWindow = loadPayoutByIdempotencyKey(
            deps.db,
            payload.idempotencyKey,
          );
          if (
            existingOutOfWindow &&
            matchesIdempotencyPayload(existingOutOfWindow, {
              branchId,
              actorUserId,
              payload,
            })
          ) {
            const replayBody: CreatePayoutResponse = {
              payout: serializePayout(existingOutOfWindow),
            };
            res.status(200).json(replayBody);
            return;
          }

          next(
            createAuthDenialError(
              403,
              "DATE_OUT_OF_WINDOW",
              AUTH_DENIAL_MESSAGES.DATE_OUT_OF_WINDOW,
            ),
          );
          return;
        }

        // 3. Normal path inside runImmediateTransaction.
        let outcome: { statusCode: 200 | 201; payout: PayoutDto };
        try {
          outcome = runImmediateTransaction(
            deps.db,
            (): { statusCode: 200 | 201; payout: PayoutDto } => {
              const existingByKey = loadPayoutByIdempotencyKey(
                deps.db,
                payload.idempotencyKey,
              );
              if (existingByKey) {
                return evaluateIdempotencyHit(existingByKey, {
                  branchId,
                  actorUserId,
                  payload,
                });
              }

              const doctorRow = deps.db
                .prepare(
                  `SELECT id
                   FROM doctors
                   WHERE id = ? AND branch_id = ?`,
                )
                .get(payload.doctorId, branchId) as { id: number } | undefined;

              if (!doctorRow) {
                throw new AppError(
                  404,
                  "DOCTOR_NOT_FOUND",
                  "Doctor not found in this branch",
                );
              }

              const owedRow = deps.db
                .prepare(
                  `SELECT COALESCE(SUM(doctor_amount), 0) AS owed_amount
                   FROM transactions
                   WHERE branch_id = ? AND doctor_id = ? AND business_date = ? AND voided_at IS NULL`,
                )
                .get(branchId, payload.doctorId, payload.forDate) as {
                owed_amount: number;
              };

              const paidRow = deps.db
                .prepare(
                  `SELECT COALESCE(SUM(amount), 0) AS paid_amount
                   FROM doctor_payouts
                   WHERE branch_id = ? AND doctor_id = ? AND for_date = ? AND reversed_at IS NULL`,
                )
                .get(branchId, payload.doctorId, payload.forDate) as {
                paid_amount: number;
              };

              const outstandingAmount =
                owedRow.owed_amount - paidRow.paid_amount;
              if (
                outstandingAmount <= 0 ||
                payload.amount > outstandingAmount
              ) {
                throw new AppError(
                  409,
                  "PAYOUT_EXCEEDS_BALANCE",
                  "Payout amount exceeds the outstanding balance for this doctor and date",
                  { outstandingAmount },
                );
              }

              const requestNow = now();
              const generatedRef = generatePayoutReference(deps.db, {
                branchId,
                now: () => requestNow,
              });

              let insertedId: number;
              try {
                const inserted = insertPayoutFn(deps.db, generatedRef, {
                  branchId,
                  idempotencyKey: payload.idempotencyKey,
                  doctorId: payload.doctorId,
                  forDate: payload.forDate,
                  amount: payload.amount,
                  method: payload.method,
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
                const mapped = mapPayoutDbError(err);
                if (mapped !== null) {
                  throw mapped;
                }
                throw err;
              }

              auditWriter(
                deps.db,
                {
                  userId: actorUserId,
                  action: "payout.created",
                  entity: "payout",
                  entityId: String(insertedId),
                  details: {
                    branchId,
                    method: payload.method,
                  },
                },
                { timestamp: generatedRef.createdAt },
              );

              const createdRow = loadPayoutByIdAndBranch(
                deps.db,
                insertedId,
                branchId,
              );
              if (!createdRow) {
                throw new Error("Created payout not found after insert");
              }

              return {
                statusCode: 201,
                payout: serializePayout(createdRow),
              };
            },
          );
        } catch (err) {
          if (err instanceof IdempotencyConstraintBackstopError) {
            const existingAfterRollback = loadPayoutByIdempotencyKey(
              deps.db,
              payload.idempotencyKey,
            );
            if (!existingAfterRollback) {
              throw err.originalError;
            }
            outcome = evaluateIdempotencyHit(existingAfterRollback, {
              branchId,
              actorUserId,
              payload,
            });
          } else {
            throw err;
          }
        }

        const responseBody: CreatePayoutResponse = {
          payout: outcome.payout,
        };
        res.status(outcome.statusCode).json(responseBody);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/:id/reverse",
    requireManagerOnly(),
    requireBranchAccess({ source: "body", field: "branchId" }),
    requireRecordBranchAccess<ReversePayoutRecordRow>({
      db: deps.db,
      table: "doctor_payouts",
      columnsSql: "id, reference, branch_id, created_at, reversed_at",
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

        const parsedBody = reversePayoutRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          next(parsedBody.error);
          return;
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const payoutId = getAuthorizedRecord<ReversePayoutRecordRow>(res).id;
        const reason = parsedBody.data.reason;

        const responseBody = runImmediateTransaction(
          deps.db,
          (): ReversePayoutResponse => {
            const fresh = deps.db
              .prepare(
                `SELECT id, reference, branch_id, created_at, reversed_at
                 FROM doctor_payouts
                 WHERE id = ? AND branch_id = ?`,
              )
              .get(payoutId, branchId) as ReversePayoutRecordRow | undefined;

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
                "MANAGER_ONLY",
                AUTH_DENIAL_MESSAGES.MANAGER_ONLY,
              );
            }

            if (fresh.reversed_at !== null) {
              throw new AppError(
                409,
                "PAYOUT_ALREADY_REVERSED",
                "This payout has already been reversed",
              );
            }

            const reversedAt = getCairoInstant(now()).isoTimestamp;
            const reversedAtMs = parseIsoTimestampInstantMs(reversedAt);
            const createdAtMs = parseIsoTimestampInstantMs(fresh.created_at);

            if (reversedAtMs < createdAtMs) {
              const gapSeconds = Math.round(
                (createdAtMs - reversedAtMs) / 1000,
              );
              logWarn(
                `WARN code=PAYOUT_CLOCK_CONFLICT gapSeconds=${gapSeconds}`,
              );
              throw new AppError(
                409,
                "PAYOUT_CLOCK_CONFLICT",
                "Unable to reverse payout right now. Please try again in a moment.",
              );
            }

            try {
              reversePayoutFn(deps.db, {
                id: fresh.id,
                branchId,
                reversedAt,
                reversedBy: actorUserId,
                reversalReason: reason,
              });
            } catch (err) {
              const mapped = mapPayoutDbError(err);
              if (mapped !== null) {
                if (mapped.code === "PAYOUT_CLOCK_CONFLICT") {
                  let gapValue: number | string = "unknown";
                  if (createdAtMs > reversedAtMs) {
                    gapValue = Math.round((createdAtMs - reversedAtMs) / 1000);
                  } else {
                    const currentCreatedRow = deps.db
                      .prepare(
                        `SELECT created_at
                         FROM doctor_payouts
                         WHERE id = ? AND branch_id = ?`,
                      )
                      .get(fresh.id, branchId) as
                      | { created_at: string }
                      | undefined;
                    if (currentCreatedRow) {
                      const realCreatedMs = parseIsoTimestampInstantMs(
                        currentCreatedRow.created_at,
                      );
                      if (realCreatedMs > reversedAtMs) {
                        gapValue = Math.round(
                          (realCreatedMs - reversedAtMs) / 1000,
                        );
                      }
                    }
                  }
                  logWarn(
                    `WARN code=PAYOUT_CLOCK_CONFLICT gapSeconds=${gapValue}`,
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
                action: "payout.reversed",
                entity: "payout",
                entityId: String(fresh.id),
                details: {
                  branchId,
                },
              },
              { timestamp: reversedAt },
            );

            const updated = deps.db
              .prepare(
                `SELECT id, reference, reversed_at
                 FROM doctor_payouts
                 WHERE id = ? AND branch_id = ?`,
              )
              .get(fresh.id, branchId) as
              | { id: number; reference: string; reversed_at: string | null }
              | undefined;

            if (!updated || updated.reversed_at === null) {
              throw new Error("Reversed payout not found after update");
            }

            return serializeReversedPayout({
              id: updated.id,
              reference: updated.reference,
              reversed_at: updated.reversed_at,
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
