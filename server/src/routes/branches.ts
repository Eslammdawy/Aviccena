import { Router } from "express";
import { AUTH_DENIAL_MESSAGES } from "../middleware/auth.js";
import { createAuthDenialError } from "../middleware/errorHandler.js";
import { emptyQuerySchema } from "../schemas/domain.js";

/**
 * Mounts `GET /api/branches`, returning the authenticated user's accessible
 * branches (`{ branches: [{ id, code, name }], defaultBranchId }`) ordered by
 * `id ASC` from the fresh per-request DB load.
 */
export function createBranchesRouter(): Router {
  const router = Router();

  router.get("/", (req, res, next) => {
    try {
      res.setHeader("Cache-Control", "no-store");

      if (!req.auth) {
        next(
          createAuthDenialError(
            401,
            "UNAUTHENTICATED",
            AUTH_DENIAL_MESSAGES.UNAUTHENTICATED,
          ),
        );
        return;
      }

      if (req.auth.user.mustChangePassword) {
        next(
          createAuthDenialError(
            403,
            "PASSWORD_CHANGE_REQUIRED",
            AUTH_DENIAL_MESSAGES.PASSWORD_CHANGE_REQUIRED,
          ),
        );
        return;
      }

      const parsedQuery = emptyQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        next(parsedQuery.error);
        return;
      }

      const branches = req.auth.allowedBranches.map(({ id, code, name }) => ({
        id,
        code,
        name,
      }));
      const defaultBranchId = req.auth.user.defaultBranchId;

      if (
        req.auth.user.role === "receptionist" &&
        (defaultBranchId === null ||
          !req.auth.allowedBranchIds.has(defaultBranchId))
      ) {
        next(
          new Error(
            "Receptionist user has missing or unlinked default branch",
          ),
        );
        return;
      }

      if (
        defaultBranchId !== null &&
        !req.auth.allowedBranchIds.has(defaultBranchId)
      ) {
        next(new Error("User default branch is not in accessible branches"));
        return;
      }

      res.status(200).json({
        branches,
        defaultBranchId,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
