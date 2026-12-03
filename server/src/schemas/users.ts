import { z } from "zod";
import { fullNameSchema, usernameSchema } from "./auth.js";
import {
  branchIdNumberSchema,
  positiveIntParamSchema,
  userRoleSchema,
} from "./domain.js";

export const userIdParamSchema = positiveIntParamSchema;

export const branchIdsSchema = z
  .array(branchIdNumberSchema)
  .superRefine((ids, ctx) => {
    const seen = new Set<number>();
    for (const id of ids) {
      if (seen.has(id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Duplicate branch IDs are not allowed",
        });
        return;
      }
      seen.add(id);
    }
  });

export const createUserRequestSchema = z
  .object({
    username: usernameSchema,
    fullName: fullNameSchema,
    role: userRoleSchema,
    defaultBranchId: branchIdNumberSchema.nullable().optional(),
    branchIds: branchIdsSchema.optional(),
  })
  .strict();

export const updateUserRequestSchema = z
  .object({
    fullName: fullNameSchema.optional(),
    role: userRoleSchema.optional(),
    defaultBranchId: branchIdNumberSchema.nullable().optional(),
    branchIds: branchIdsSchema.optional(),
    confirmMembershipReview: z.boolean().optional(),
    reviewVersion: z.string().min(1).max(512).optional(),
  })
  .strict();

export const emptyActionBodySchema = z.object({}).strict();
