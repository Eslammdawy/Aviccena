import { Router } from "express";
import {
  DEFAULT_MAX_TRANSACTION_AMOUNT_EGP,
  MAX_CONFIGURABLE_TRANSACTION_AMOUNT_EGP,
} from "../config/env.js";
import { AUTH_DENIAL_MESSAGES, requireRole } from "../middleware/auth.js";
import { createAuthDenialError } from "../middleware/errorHandler.js";
import { emptyQuerySchema } from "../schemas/domain.js";

export interface BillingLimitsDto {
  readonly maxTransactionAmountEgp: number;
}

export interface BillingLimitsResponse {
  readonly limits: BillingLimitsDto;
}

export interface BillingRouterDeps {
  readonly maxTransactionAmountEgp?: number;
}

/**
 * Explicit serializer for `GET /api/billing/limits`.
 * Returns only `{ limits: { maxTransactionAmountEgp } }` and nothing else.
 */
export function serializeBillingLimits(
  maxTransactionAmountEgp: number,
): BillingLimitsResponse {
  return {
    limits: {
      maxTransactionAmountEgp,
    },
  };
}

/**
 * Mounts global (non-branch) billing configuration routes behind authentication
 * and the `must_change_password` gate.
 */
export function createBillingRouter(deps: BillingRouterDeps = {}): Router {
  const router = Router();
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

  router.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  router.get(
    "/limits",
    requireRole("receptionist", "manager"),
    (req, res, next) => {
      try {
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

        const parsedQuery = emptyQuerySchema.safeParse(req.query);
        if (!parsedQuery.success) {
          next(parsedQuery.error);
          return;
        }

        res.status(200).json(serializeBillingLimits(maxTransactionAmountEgp));
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
