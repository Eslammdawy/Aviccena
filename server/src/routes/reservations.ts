import type Database from "better-sqlite3";
import { Router, type Request } from "express";
import type { UserRole } from "../auth/sessions.js";
import { alignToWholeSecondMs } from "../auth/sessions.js";
import {
  DEFAULT_RESERVATION_PAST_GRACE_MINUTES,
  MAX_RESERVATION_PAST_GRACE_MINUTES,
} from "../config/env.js";
import { RESERVATION_UPDATED_FIELDS, writeAuditLog } from "../db/audit.js";
import {
  generateReservationReference,
  insertReservation,
} from "../db/reservations.js";
import { runImmediateTransaction } from "../db/transactions.js";
import {
  AUTH_DENIAL_MESSAGES,
  getAuthorizedRecord,
  requireBranchAccess,
  requireRecordBranchAccess,
  requireRole,
} from "../middleware/auth.js";
import { AppError, createAuthDenialError } from "../middleware/errorHandler.js";
import { emptyQuerySchema, recordIdParamSchema } from "../schemas/domain.js";
import {
  createReservationRequestSchema,
  listReservationsQuerySchema,
  patchReservationRequestSchema,
  type PatchReservationRequest,
} from "../schemas/reservations.js";
import {
  checkReservationDateTimeLimits,
  formatCairoDate,
  formatCairoIsoTimestamp,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";

export type ReservationStatus = "booked" | "completed" | "cancelled" | "no_show";

interface ReservationListDbRow {
  id: number;
  reference: string;
  doctor_id: number;
  patient_name: string;
  phone: string;
  date: string;
  time: string;
  room: string | null;
  status: ReservationStatus;
}

interface ReservationDbRow extends ReservationListDbRow {
  branch_id: number;
  updated_at: string;
}

export interface ReservationDto {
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

export interface ReservationsRouterDeps {
  db: Database.Database;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
  pastGraceMinutes?: number;
}

const RESERVATION_LIST_COLUMNS_SQL =
  "id, reference, doctor_id, patient_name, phone, date, time, room, status";
const RESERVATION_RECORD_COLUMNS_SQL =
  "id, reference, branch_id, doctor_id, patient_name, phone, date, time, room, status, updated_at";

const UNIQUE_SLOT_ERROR_REGEX =
  /UNIQUE constraint failed:\s*(?:reservations\.doctor_id,\s*reservations\.date,\s*reservations\.time|index 'idx_reservations_unique_active_slot')/i;

const parsedPatchPayloads = new WeakMap<Request, PatchReservationRequest>();

type ReservationUpdatedField = (typeof RESERVATION_UPDATED_FIELDS)[number];

function computeMonotonicNowIso(
  previousIso: string,
  now: () => Date,
): string {
  const alignedNowMs = alignToWholeSecondMs(now());
  const previousMs = parseIsoTimestampInstantMs(previousIso);
  return formatCairoIsoTimestamp(new Date(Math.max(alignedNowMs, previousMs)));
}

function toReservationDto(row: ReservationListDbRow): ReservationDto {
  return {
    id: row.id,
    reference: row.reference,
    doctorId: row.doctor_id,
    patientName: row.patient_name,
    phone: row.phone,
    date: row.date,
    time: row.time,
    room: row.room,
    status: row.status,
  };
}

function loadReservationRowByIdAndBranch(
  db: Database.Database,
  reservationId: number,
  branchId: number,
): ReservationDbRow | undefined {
  return db
    .prepare(
      `SELECT ${RESERVATION_RECORD_COLUMNS_SQL}
       FROM reservations
       WHERE id = ? AND branch_id = ?`,
    )
    .get(reservationId, branchId) as ReservationDbRow | undefined;
}

function isManagerOnlyCorrection(
  from: ReservationStatus,
  to: ReservationStatus,
): boolean {
  return (
    (from === "completed" && (to === "no_show" || to === "booked")) ||
    (from === "no_show" && (to === "completed" || to === "booked"))
  );
}

/**
 * Maps SQLite reservation/transaction constraint and trigger errors to structured
 * domain `AppError` responses without leaking raw SQLite details or patient data.
 */
export function mapReservationDbError(err: unknown): AppError | null {
  if (!(err instanceof Error)) {
    return null;
  }

  if (UNIQUE_SLOT_ERROR_REGEX.test(err.message)) {
    return new AppError(
      409,
      "SLOT_TAKEN",
      "This doctor is already booked for the selected date and time",
    );
  }

  if (/Cancelled reservations are final/i.test(err.message)) {
    return new AppError(
      409,
      "INVALID_STATUS_TRANSITION",
      "This reservation status transition is not allowed",
    );
  }

  if (/Cannot cancel a reservation with an active payment/i.test(err.message)) {
    return new AppError(
      409,
      "RESERVATION_HAS_PAYMENT",
      "Cannot cancel a reservation that has an active payment",
    );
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

export function createReservationsRouter(deps: ReservationsRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;
  const pastGraceMinutes =
    deps.pastGraceMinutes ?? DEFAULT_RESERVATION_PAST_GRACE_MINUTES;

  if (
    !Number.isSafeInteger(pastGraceMinutes) ||
    pastGraceMinutes < 0 ||
    pastGraceMinutes > MAX_RESERVATION_PAST_GRACE_MINUTES
  ) {
    throw new Error(
      `pastGraceMinutes must be an integer between 0 and ${MAX_RESERVATION_PAST_GRACE_MINUTES}`,
    );
  }

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get(
    "/",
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

        const parsedQuery = listReservationsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          next(parsedQuery.error);
          return;
        }

        const branchId = req.auth.branchId;
        const targetDate = parsedQuery.data.date ?? formatCairoDate(now());
        const clauses = ["branch_id = ?", "date = ?"];
        const params: Array<number | string> = [branchId, targetDate];

        if (parsedQuery.data.doctorId !== undefined) {
          clauses.push("doctor_id = ?");
          params.push(parsedQuery.data.doctorId);
        }

        if (parsedQuery.data.status !== undefined) {
          clauses.push("status = ?");
          params.push(parsedQuery.data.status);
        }

        const rows = deps.db
          .prepare(
            `SELECT ${RESERVATION_LIST_COLUMNS_SQL}
             FROM reservations
             WHERE ${clauses.join(" AND ")}
             ORDER BY time ASC, id ASC`,
          )
          .all(...params) as ReservationListDbRow[];

        res.status(200).json({
          reservations: rows.map(toReservationDto),
        });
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

        const parsedBody = createReservationRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          next(parsedBody.error);
          return;
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const { doctorId, patientName, phone, date, time, room } =
          parsedBody.data;

        const requestNow = now();
        const limitCheck = checkReservationDateTimeLimits(
          date,
          time,
          requestNow,
          pastGraceMinutes,
        );

        if (limitCheck === "past") {
          next(
            new AppError(
              400,
              "RESERVATION_IN_PAST",
              "Reservation date and time cannot be in the past",
            ),
          );
          return;
        }

        if (limitCheck === "too_far_ahead") {
          next(
            new AppError(
              400,
              "RESERVATION_TOO_FAR_AHEAD",
              "Reservation date cannot be more than one year ahead",
            ),
          );
          return;
        }

        const reservation = runImmediateTransaction(
          deps.db,
          (): ReservationDto => {
            const doctorRow = deps.db
              .prepare(
                `SELECT id, active
                 FROM doctors
                 WHERE id = ? AND branch_id = ?`,
              )
              .get(doctorId, branchId) as
              | { id: number; active: number }
              | undefined;

            if (!doctorRow) {
              throw new AppError(
                404,
                "DOCTOR_NOT_FOUND",
                "Doctor not found in this branch",
              );
            }

            if (doctorRow.active !== 1) {
              throw new AppError(
                409,
                "DOCTOR_INACTIVE",
                "Doctor is inactive and cannot accept new reservations",
              );
            }

            const generatedRef = generateReservationReference(deps.db, {
              branchId,
              now: () => requestNow,
            });

            let insertedId: number;
            try {
              const inserted = insertReservation(deps.db, generatedRef, {
                branchId,
                doctorId,
                patientName,
                phone,
                date,
                time,
                room,
                createdBy: actorUserId,
              });
              insertedId = inserted.id;
            } catch (err) {
              const mapped = mapReservationDbError(err);
              if (mapped !== null) {
                throw mapped;
              }
              throw err;
            }

            auditWriter(
              deps.db,
              {
                userId: actorUserId,
                action: "reservation.created",
                entity: "reservation",
                entityId: String(insertedId),
                details: {
                  branchId,
                },
              },
              { timestamp: generatedRef.createdAt },
            );

            const createdRow = loadReservationRowByIdAndBranch(
              deps.db,
              insertedId,
              branchId,
            );
            if (!createdRow) {
              throw new Error("Created reservation not found after insert");
            }
            return toReservationDto(createdRow);
          },
        );

        res.status(201).json({ reservation });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    "/:id",
    requireRole("receptionist", "manager"),
    requireBranchAccess({ source: "body", field: "branchId" }),
    (req, _res, next) => {
      const parsedId = recordIdParamSchema.safeParse(req.params.id);
      if (!parsedId.success) {
        next(
          new AppError(
            400,
            "VALIDATION_ERROR",
            "Invalid id route parameter",
          ),
        );
        return;
      }

      const parsedQuery = emptyQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        next(parsedQuery.error);
        return;
      }

      const parsedBody = patchReservationRequestSchema.safeParse(req.body);
      if (!parsedBody.success) {
        next(parsedBody.error);
        return;
      }

      parsedPatchPayloads.set(req, parsedBody.data);
      next();
    },
    requireRecordBranchAccess<ReservationDbRow>({
      db: deps.db,
      table: "reservations",
      columnsSql: RESERVATION_RECORD_COLUMNS_SQL,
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

        const parsedBody = parsedPatchPayloads.get(req);
        if (!parsedBody) {
          throw new Error("Parsed PATCH reservation payload missing");
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const reservationId = getAuthorizedRecord<ReservationDbRow>(res).id;

        const reservation = runImmediateTransaction(
          deps.db,
          (): ReservationDto => {
            const fresh = loadReservationRowByIdAndBranch(
              deps.db,
              reservationId,
              branchId,
            );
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

            if (actorRow.role === "receptionist") {
              const membership = deps.db
                .prepare(
                  `SELECT 1 AS ok
                   FROM user_branches
                   WHERE user_id = ? AND branch_id = ?`,
                )
                .get(actorUserId, branchId) as { ok: number } | undefined;

              if (!membership) {
                throw createAuthDenialError(
                  403,
                  "FORBIDDEN",
                  AUTH_DENIAL_MESSAGES.FORBIDDEN,
                );
              }
            }

            if (parsedBody.kind === "status") {
              const targetStatus = parsedBody.status;

              if (fresh.status === targetStatus) {
                return toReservationDto(fresh);
              }

              if (fresh.status === "booked") {
                // Every authenticated branch-authorized role may move booked -> completed/cancelled/no_show.
              } else if (isManagerOnlyCorrection(fresh.status, targetStatus)) {
                if (actorRow.role !== "manager") {
                  throw createAuthDenialError(
                    403,
                    "STATUS_CHANGE_MANAGER_ONLY",
                    AUTH_DENIAL_MESSAGES.STATUS_CHANGE_MANAGER_ONLY,
                  );
                }
              } else {
                throw new AppError(
                  409,
                  "INVALID_STATUS_TRANSITION",
                  "This reservation status transition is not allowed",
                );
              }

              if (targetStatus === "cancelled") {
                const activePayment = deps.db
                  .prepare(
                    `SELECT 1 AS ok
                     FROM transactions
                     WHERE reservation_id = ? AND voided_at IS NULL
                     LIMIT 1`,
                  )
                  .get(reservationId) as { ok: number } | undefined;

                if (activePayment) {
                  throw new AppError(
                    409,
                    "RESERVATION_HAS_PAYMENT",
                    "Cannot cancel a reservation that has an active payment",
                  );
                }
              }

              const updatedAt = computeMonotonicNowIso(fresh.updated_at, now);
              try {
                deps.db
                  .prepare(
                    `UPDATE reservations
                     SET status = ?, updated_at = ?
                     WHERE id = ? AND branch_id = ?`,
                  )
                  .run(targetStatus, updatedAt, reservationId, branchId);
              } catch (err) {
                const mapped = mapReservationDbError(err);
                if (mapped !== null) {
                  throw mapped;
                }
                throw err;
              }

              auditWriter(
                deps.db,
                {
                  userId: actorUserId,
                  action: "reservation.status_changed",
                  entity: "reservation",
                  entityId: String(reservationId),
                  details: {
                    branchId,
                    from: fresh.status,
                    to: targetStatus,
                  },
                },
                { timestamp: updatedAt },
              );

              const updatedRow = loadReservationRowByIdAndBranch(
                deps.db,
                reservationId,
                branchId,
              );
              if (!updatedRow) {
                throw new Error("Updated reservation not found");
              }
              return toReservationDto(updatedRow);
            }

            // Detail-edit path
            if (fresh.status !== "booked") {
              throw new AppError(
                409,
                "RESERVATION_NOT_EDITABLE",
                "This booking can no longer be edited.",
              );
            }

            const nextPatientName =
              parsedBody.patientName !== undefined
                ? parsedBody.patientName
                : fresh.patient_name;
            const nextPhone =
              parsedBody.phone !== undefined ? parsedBody.phone : fresh.phone;
            const nextDate =
              parsedBody.date !== undefined ? parsedBody.date : fresh.date;
            const nextTime =
              parsedBody.time !== undefined ? parsedBody.time : fresh.time;
            const nextRoom =
              parsedBody.room !== undefined ? parsedBody.room : fresh.room;

            const changedFields: ReservationUpdatedField[] = [];
            if (nextPatientName !== fresh.patient_name) {
              changedFields.push("patientName");
            }
            if (nextPhone !== fresh.phone) {
              changedFields.push("phone");
            }
            if (nextDate !== fresh.date) {
              changedFields.push("date");
            }
            if (nextTime !== fresh.time) {
              changedFields.push("time");
            }
            if (nextRoom !== fresh.room) {
              changedFields.push("room");
            }

            if (changedFields.length === 0) {
              return toReservationDto(fresh);
            }

            const dateOrTimeChanged =
              nextDate !== fresh.date || nextTime !== fresh.time;
            const roomChanged = nextRoom !== fresh.room;
            const requestNow = now();

            if (dateOrTimeChanged) {
              const doctorRow = deps.db
                .prepare(
                  `SELECT id, active
                   FROM doctors
                   WHERE id = ? AND branch_id = ?`,
                )
                .get(fresh.doctor_id, branchId) as
                | { id: number; active: number }
                | undefined;

              if (!doctorRow) {
                throw new AppError(
                  404,
                  "DOCTOR_NOT_FOUND",
                  "Doctor not found in this branch",
                );
              }

              if (doctorRow.active !== 1) {
                throw new AppError(
                  409,
                  "DOCTOR_INACTIVE",
                  "Doctor is inactive and cannot accept new reservations",
                );
              }

              const limitCheck = checkReservationDateTimeLimits(
                nextDate,
                nextTime,
                requestNow,
                pastGraceMinutes,
              );

              if (limitCheck === "past") {
                throw new AppError(
                  400,
                  "RESERVATION_IN_PAST",
                  "Reservation date and time cannot be in the past",
                );
              }

              if (limitCheck === "too_far_ahead") {
                throw new AppError(
                  400,
                  "RESERVATION_TOO_FAR_AHEAD",
                  "Reservation date cannot be more than one year ahead",
                );
              }
            }

            if (dateOrTimeChanged || roomChanged) {
              const conflict = deps.db
                .prepare(
                  `SELECT 1 AS ok
                   FROM reservations
                   WHERE doctor_id = ?
                     AND date = ?
                     AND time = ?
                     AND status != 'cancelled'
                     AND id != ?
                   LIMIT 1`,
                )
                .get(fresh.doctor_id, nextDate, nextTime, reservationId) as
                | { ok: number }
                | undefined;

              if (conflict) {
                throw new AppError(
                  409,
                  "SLOT_TAKEN",
                  "This doctor is already booked for the selected date and time",
                );
              }
            }

            const updatedAt = computeMonotonicNowIso(
              fresh.updated_at,
              () => requestNow,
            );

            try {
              deps.db
                .prepare(
                  `UPDATE reservations
                   SET patient_name = ?,
                       phone = ?,
                       date = ?,
                       time = ?,
                       room = ?,
                       updated_at = ?
                   WHERE id = ? AND branch_id = ?`,
                )
                .run(
                  nextPatientName,
                  nextPhone,
                  nextDate,
                  nextTime,
                  nextRoom,
                  updatedAt,
                  reservationId,
                  branchId,
                );
            } catch (err) {
              const mapped = mapReservationDbError(err);
              if (mapped !== null) {
                throw mapped;
              }
              throw err;
            }

            auditWriter(
              deps.db,
              {
                userId: actorUserId,
                action: "reservation.updated",
                entity: "reservation",
                entityId: String(reservationId),
                details: {
                  branchId,
                  changedFields,
                },
              },
              { timestamp: updatedAt },
            );

            const updatedRow = loadReservationRowByIdAndBranch(
              deps.db,
              reservationId,
              branchId,
            );
            if (!updatedRow) {
              throw new Error("Updated reservation not found");
            }
            return toReservationDto(updatedRow);
          },
        );

        res.status(200).json({ reservation });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
