import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createPayoutRequestSchema,
  listPayoutsQuerySchema,
  PAYOUT_METHODS,
  reversePayoutRequestSchema,
  serializePayout,
  serializePayoutBalance,
  serializePayoutListItem,
  serializeReversedPayout,
} from "./payouts.js";

interface SharedVoidReasonValidVector {
  name: string;
  note: string;
  input: string;
  normalized: string;
}

interface SharedVoidReasonInvalidVector {
  name: string;
  note: string;
  input: string;
  category:
    | "too_short"
    | "too_long"
    | "no_letter"
    | "digit_run"
    | "forbidden_character";
}

interface SharedVoidReasonVectorsFile {
  version: number;
  valid: SharedVoidReasonValidVector[];
  invalid: SharedVoidReasonInvalidVector[];
}

function loadSharedVoidReasonVectors(): SharedVoidReasonVectorsFile {
  const filePath = path.resolve(
    import.meta.dirname,
    "../../../shared/void-reason-test-vectors.json",
  );
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as SharedVoidReasonVectorsFile;
}

describe("payout schemas and serializers", () => {
  const validUuidUpper = "550E8400-E29B-41D4-A716-446655440000";
  const validUuidLower = "550e8400-e29b-41d4-a716-446655440000";

  it("validates listPayoutsQuerySchema strictly (rejects unknown keys, duplicates, and invalid dates)", () => {
    expect(
      listPayoutsQuerySchema.parse({ branchId: "1", date: "2026-12-06" }),
    ).toEqual({ branchId: 1, date: "2026-12-06" });

    expect(listPayoutsQuerySchema.parse({ branchId: "2" })).toEqual({
      branchId: 2,
    });

    expect(
      listPayoutsQuerySchema.safeParse({ branchId: ["1", "2"] }).success,
    ).toBe(false);
    expect(
      listPayoutsQuerySchema.safeParse({
        branchId: "1",
        date: ["2026-12-06", "2026-12-05"],
      }).success,
    ).toBe(false);
    expect(
      listPayoutsQuerySchema.safeParse({ branchId: "1", extra: "1" }).success,
    ).toBe(false);
    expect(
      listPayoutsQuerySchema.safeParse({ branchId: "1", date: "2026-02-30" })
        .success,
    ).toBe(false);
  });

  it("validates createPayoutRequestSchema bounds, methods, UUID normalization, and strictness", () => {
    const schema = createPayoutRequestSchema(50_000);

    const parsed = schema.parse({
      branchId: 1,
      idempotencyKey: validUuidUpper,
      doctorId: 10,
      forDate: "2026-12-06",
      amount: 500,
      method: "cash",
    });
    expect(parsed).toEqual({
      branchId: 1,
      idempotencyKey: validUuidLower,
      doctorId: 10,
      forDate: "2026-12-06",
      amount: 500,
      method: "cash",
    });

    expect(PAYOUT_METHODS).toEqual(["cash", "bank_transfer"]);

    // Rejects card and insurance (payouts only allow cash and bank_transfer)
    expect(
      schema.safeParse({
        branchId: 1,
        idempotencyKey: validUuidLower,
        doctorId: 10,
        forDate: "2026-12-06",
        amount: 500,
        method: "card",
      }).success,
    ).toBe(false);

    // Rejects 0, negative, float, and over-cap amounts
    for (const badAmount of [0, -10, 12.5, 50_001]) {
      expect(
        schema.safeParse({
          branchId: 1,
          idempotencyKey: validUuidLower,
          doctorId: 10,
          forDate: "2026-12-06",
          amount: badAmount,
          method: "bank_transfer",
        }).success,
      ).toBe(false);
    }

    // Rejects unknown fields
    expect(
      schema.safeParse({
        branchId: 1,
        idempotencyKey: validUuidLower,
        doctorId: 10,
        forDate: "2026-12-06",
        amount: 100,
        method: "cash",
        createdBy: 1,
      }).success,
    ).toBe(false);
  });

  it("validates reversePayoutRequestSchema against all shared void-reason test vectors", () => {
    const vectors = loadSharedVoidReasonVectors();
    expect(vectors.valid.length).toBeGreaterThan(0);
    expect(vectors.invalid.length).toBeGreaterThan(0);

    for (const vec of vectors.valid) {
      const parsed = reversePayoutRequestSchema.safeParse({
        branchId: 1,
        reason: vec.input,
      });
      expect(parsed.success, `expected valid vector "${vec.name}"`).toBe(true);
      if (parsed.success) {
        expect(parsed.data.reason).toBe(vec.normalized);
      }
    }

    for (const vec of vectors.invalid) {
      const parsed = reversePayoutRequestSchema.safeParse({
        branchId: 1,
        reason: vec.input,
      });
      expect(parsed.success, `expected invalid vector "${vec.name}"`).toBe(
        false,
      );
    }

    expect(
      reversePayoutRequestSchema.safeParse({
        branchId: 1,
        reason: "Duplicate payout entry",
        reversedBy: 99,
      }).success,
    ).toBe(false);
  });

  it("emits exact key sets from explicit serializers and exposes reversalReason only to managers", () => {
    const balance = serializePayoutBalance({
      doctor_id: 5,
      doctor_name: "Dr. Salma",
      active: 0,
      owed_amount: 1000,
      paid_amount: 400,
      outstanding_amount: 600,
      // @ts-expect-error extra DB field must not leak
      phone: "01012345678",
    });
    expect(balance).toEqual({
      doctorId: 5,
      doctorName: "Dr. Salma",
      active: false,
      owedAmount: 1000,
      paidAmount: 400,
      outstandingAmount: 600,
    });
    expect(Object.keys(balance).sort()).toEqual([
      "active",
      "doctorId",
      "doctorName",
      "outstandingAmount",
      "owedAmount",
      "paidAmount",
    ]);

    const payout = serializePayout({
      id: 11,
      reference: "BR1-PAY-2026-0001",
      doctor_id: 5,
      for_date: "2026-12-06",
      amount: 400,
      method: "cash",
      created_at: "2026-12-06T12:00:00+02:00",
      // @ts-expect-error extra sensitive fields must not leak
      idempotency_key: "secret-uuid",
      created_by: 2,
    });
    expect(Object.keys(payout).sort()).toEqual([
      "amount",
      "createdAt",
      "doctorId",
      "forDate",
      "id",
      "method",
      "reference",
    ]);
    expect("doctorName" in payout).toBe(false);
    expect("doctorActive" in payout).toBe(false);

    const rawListRow = {
      id: 11,
      reference: "BR1-PAY-2026-0001",
      doctor_id: 5,
      doctor_name: "Dr. Salma",
      doctor_active: 0,
      for_date: "2026-12-06",
      amount: 400,
      method: "bank_transfer" as const,
      created_at: "2026-12-06T12:00:00+02:00",
      reversed_at: "2026-12-06T13:00:00+02:00",
      reversal_reason: "Entered wrong bank transfer",
      created_by: 2,
      reversed_by: 1,
      idempotency_key: "secret-uuid",
    };

    const recItem = serializePayoutListItem(rawListRow, {
      includeReversalReason: false,
    });
    expect(Object.keys(recItem).sort()).toEqual([
      "amount",
      "createdAt",
      "doctorActive",
      "doctorId",
      "doctorName",
      "forDate",
      "id",
      "method",
      "reference",
      "reversed",
      "reversedAt",
    ]);
    expect(recItem.doctorName).toBe("Dr. Salma");
    expect(recItem.doctorActive).toBe(false);
    expect("reversalReason" in recItem).toBe(false);

    const mgrItem = serializePayoutListItem(rawListRow, {
      includeReversalReason: true,
    });
    expect(Object.keys(mgrItem).sort()).toEqual([
      "amount",
      "createdAt",
      "doctorActive",
      "doctorId",
      "doctorName",
      "forDate",
      "id",
      "method",
      "reference",
      "reversalReason",
      "reversed",
      "reversedAt",
    ]);
    expect(mgrItem.doctorName).toBe("Dr. Salma");
    expect(mgrItem.doctorActive).toBe(false);
    expect(mgrItem.reversalReason).toBe("Entered wrong bank transfer");

    const reversedResp = serializeReversedPayout({
      id: 11,
      reference: "BR1-PAY-2026-0001",
      reversed_at: "2026-12-06T13:00:00+02:00",
      // @ts-expect-error extra fields must not leak
      reversal_reason: "Secret reason",
      reversed_by: 1,
    });
    expect(reversedResp).toEqual({
      payout: {
        id: 11,
        reference: "BR1-PAY-2026-0001",
        reversedAt: "2026-12-06T13:00:00+02:00",
      },
    });
    expect("doctorName" in reversedResp.payout).toBe(false);
    expect("doctorActive" in reversedResp.payout).toBe(false);
  });
});
