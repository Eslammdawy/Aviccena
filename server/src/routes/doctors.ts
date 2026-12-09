import type Database from "better-sqlite3";
import { Router } from "express";
import { alignToWholeSecondMs } from "../auth/sessions.js";
import { writeAuditLog } from "../db/audit.js";
import {
  AUTH_DENIAL_MESSAGES,
  getAuthorizedRecord,
  requireBranchAccess,
  requireManagerOnly,
  requireRecordBranchAccess,
  requireRole,
} from "../middleware/auth.js";
import { AppError, createAuthDenialError } from "../middleware/errorHandler.js";
import {
  createDoctorRequestSchema,
  listDoctorsQuerySchema,
  updateDoctorRequestSchema,
} from "../schemas/doctors.js";
import { emptyQuerySchema } from "../schemas/domain.js";
import {
  formatCairoDate,
  formatCairoIsoTimestamp,
  parseIsoTimestampInstantMs,
} from "../utils/time.js";

interface DoctorListDbRow {
  id: number;
  name: string;
  specialty: string;
  active: number;
}

interface DoctorDbRow extends DoctorListDbRow {
  branch_id: number;
  created_at: string;
  updated_at: string;
}

export interface DoctorDto {
  id: number;
  name: string;
  specialty: string;
  active: boolean;
}

export interface DoctorsRouterDeps {
  db: Database.Database;
  now?: () => Date;
  auditWriter?: typeof writeAuditLog;
}

function computeMonotonicNowIso(
  previousIso: string | null,
  now: () => Date,
): string {
  const alignedNowMs = alignToWholeSecondMs(now());
  if (previousIso === null) {
    return formatCairoIsoTimestamp(new Date(alignedNowMs));
  }
  const previousMs = parseIsoTimestampInstantMs(previousIso);
  return formatCairoIsoTimestamp(new Date(Math.max(alignedNowMs, previousMs)));
}

function toDoctorDto(row: DoctorListDbRow): DoctorDto {
  return {
    id: row.id,
    name: row.name,
    specialty: row.specialty,
    active: row.active === 1,
  };
}

function isUniqueDoctorNameError(err: unknown): boolean {
  return (
    err instanceof Error &&
    /UNIQUE constraint failed:\s*(?:doctors\.branch_id,\s*doctors\.name|index 'idx_doctors_branch_name_nocase')/i.test(
      err.message,
    )
  );
}

function loadDoctorRowByIdAndBranch(
  db: Database.Database,
  doctorId: number,
  branchId: number,
): DoctorDbRow | undefined {
  return db
    .prepare(
      `SELECT id, branch_id, name, specialty, active, created_at, updated_at
       FROM doctors
       WHERE id = ? AND branch_id = ?`,
    )
    .get(doctorId, branchId) as DoctorDbRow | undefined;
}

export function createDoctorsRouter(deps: DoctorsRouterDeps): Router {
  const router = Router();
  const now = deps.now ?? (() => new Date());
  const auditWriter = deps.auditWriter ?? writeAuditLog;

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

        const parsedQuery = listDoctorsQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          next(parsedQuery.error);
          return;
        }

        const includeInactive = parsedQuery.data.includeInactive === "true";
        if (includeInactive && req.auth.user.role !== "manager") {
          next(
            createAuthDenialError(
              403,
              "MANAGER_ONLY_OPTION",
              AUTH_DENIAL_MESSAGES.MANAGER_ONLY_OPTION,
            ),
          );
          return;
        }

        const branchId = req.auth.branchId;
        const rows = (
          includeInactive
            ? deps.db
                .prepare(
                  `SELECT id, name, specialty, active
                   FROM doctors
                   WHERE branch_id = ?
                   ORDER BY active DESC, name COLLATE NOCASE ASC, id ASC`,
                )
                .all(branchId)
            : deps.db
                .prepare(
                  `SELECT id, name, specialty, active
                   FROM doctors
                   WHERE branch_id = ? AND active = 1
                   ORDER BY active DESC, name COLLATE NOCASE ASC, id ASC`,
                )
                .all(branchId)
        ) as DoctorListDbRow[];

        res.status(200).json({
          doctors: rows.map(toDoctorDto),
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

        const parsedBody = createDoctorRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          next(parsedBody.error);
          return;
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const { name, specialty } = parsedBody.data;

        const createInTx = deps.db.transaction((): DoctorDto => {
          const duplicate = deps.db
            .prepare(
              `SELECT id
               FROM doctors
               WHERE branch_id = ? AND name = ? COLLATE NOCASE`,
            )
            .get(branchId, name) as { id: number } | undefined;

          if (duplicate) {
            throw new AppError(
              409,
              "DOCTOR_NAME_TAKEN",
              "A doctor with this name already exists in this branch",
            );
          }

          const createdAt = computeMonotonicNowIso(null, now);
          let doctorId: number;
          try {
            const info = deps.db
              .prepare(
                `INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at)
                 VALUES (?, ?, ?, 1, ?, ?)`,
              )
              .run(branchId, name, specialty, createdAt, createdAt);
            doctorId = Number(info.lastInsertRowid);
          } catch (err) {
            if (isUniqueDoctorNameError(err)) {
              throw new AppError(
                409,
                "DOCTOR_NAME_TAKEN",
                "A doctor with this name already exists in this branch",
              );
            }
            throw err;
          }

          auditWriter(
            deps.db,
            {
              userId: actorUserId,
              action: "doctor.created",
              entity: "doctor",
              entityId: String(doctorId),
              details: {
                branchId,
              },
            },
            { timestamp: createdAt },
          );

          const createdRow = loadDoctorRowByIdAndBranch(
            deps.db,
            doctorId,
            branchId,
          );
          if (!createdRow) {
            throw new Error("Created doctor not found after insert");
          }
          return toDoctorDto(createdRow);
        });

        const doctor = createInTx.immediate();
        res.status(201).json({ doctor });
      } catch (err) {
        next(err);
      }
    },
  );

  router.patch(
    "/:id",
    requireManagerOnly(),
    requireBranchAccess({ source: "body", field: "branchId" }),
    requireRecordBranchAccess<DoctorDbRow>({
      db: deps.db,
      table: "doctors",
      columnsSql: "id, branch_id, name, specialty, active, created_at, updated_at",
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

        const parsedBody = updateDoctorRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          next(parsedBody.error);
          return;
        }

        const payload = parsedBody.data;
        if (
          payload.name === undefined &&
          payload.specialty === undefined &&
          payload.active === undefined
        ) {
          next(
            new AppError(
              400,
              "VALIDATION_ERROR",
              "At least one field must be provided to update",
            ),
          );
          return;
        }

        const branchId = req.auth.branchId;
        const actorUserId = req.auth.user.id;
        const doctorId = getAuthorizedRecord<DoctorDbRow>(res).id;

        const updateInTx = deps.db.transaction((): DoctorDto => {
          const fresh = loadDoctorRowByIdAndBranch(deps.db, doctorId, branchId);
          if (!fresh) {
            throw createAuthDenialError(
              404,
              "NOT_FOUND",
              AUTH_DENIAL_MESSAGES.NOT_FOUND,
            );
          }

          const nextName = payload.name ?? fresh.name;
          const nextSpecialty = payload.specialty ?? fresh.specialty;
          const nextActive =
            payload.active !== undefined
              ? payload.active
                ? 1
                : 0
              : fresh.active;

          const nameChanged = nextName !== fresh.name;
          const specialtyChanged = nextSpecialty !== fresh.specialty;
          const activeChanged = nextActive !== fresh.active;

          if (!nameChanged && !specialtyChanged && !activeChanged) {
            return toDoctorDto(fresh);
          }

          if (nameChanged) {
            const duplicate = deps.db
              .prepare(
                `SELECT id
                 FROM doctors
                 WHERE branch_id = ? AND name = ? COLLATE NOCASE AND id != ?`,
              )
              .get(branchId, nextName, doctorId) as { id: number } | undefined;

            if (duplicate) {
              throw new AppError(
                409,
                "DOCTOR_NAME_TAKEN",
                "A doctor with this name already exists in this branch",
              );
            }
          }

          if (fresh.active === 1 && nextActive === 0) {
            const todayCairo = formatCairoDate(now());
            const bookingCountRow = deps.db
              .prepare(
                `SELECT COUNT(*) AS count
                 FROM reservations
                 WHERE branch_id = ?
                   AND doctor_id = ?
                   AND status = 'booked'
                   AND date >= ?`,
              )
              .get(branchId, doctorId, todayCairo) as { count: number };

            if (bookingCountRow.count > 0) {
              throw new AppError(
                409,
                "DOCTOR_HAS_UPCOMING_BOOKINGS",
                "Cannot deactivate a doctor with upcoming booked reservations",
                {
                  upcomingBookingsCount: bookingCountRow.count,
                },
              );
            }
          }

          const updatedAt = computeMonotonicNowIso(fresh.updated_at, now);
          try {
            deps.db
              .prepare(
                `UPDATE doctors
                 SET name = ?, specialty = ?, active = ?, updated_at = ?
                 WHERE id = ? AND branch_id = ?`,
              )
              .run(
                nextName,
                nextSpecialty,
                nextActive,
                updatedAt,
                doctorId,
                branchId,
              );
          } catch (err) {
            if (isUniqueDoctorNameError(err)) {
              throw new AppError(
                409,
                "DOCTOR_NAME_TAKEN",
                "A doctor with this name already exists in this branch",
              );
            }
            throw err;
          }

          if (nameChanged || specialtyChanged) {
            const changedFields: Array<"name" | "specialty"> = [];
            if (nameChanged) {
              changedFields.push("name");
            }
            if (specialtyChanged) {
              changedFields.push("specialty");
            }

            auditWriter(
              deps.db,
              {
                userId: actorUserId,
                action: "doctor.updated",
                entity: "doctor",
                entityId: String(doctorId),
                details: {
                  branchId,
                  changedFields,
                },
              },
              { timestamp: updatedAt },
            );
          }

          if (activeChanged) {
            auditWriter(
              deps.db,
              {
                userId: actorUserId,
                action:
                  nextActive === 0
                    ? "doctor.deactivated"
                    : "doctor.reactivated",
                entity: "doctor",
                entityId: String(doctorId),
                details: {
                  branchId,
                },
              },
              { timestamp: updatedAt },
            );
          }

          const updatedRow = loadDoctorRowByIdAndBranch(
            deps.db,
            doctorId,
            branchId,
          );
          if (!updatedRow) {
            throw new Error("Updated doctor not found");
          }
          return toDoctorDto(updatedRow);
        });

        const doctor = updateInTx.immediate();
        res.status(200).json({ doctor });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
