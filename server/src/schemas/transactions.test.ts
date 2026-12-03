import { describe, expect, it } from "vitest";
import {
  createTransactionRequestSchema,
  idempotencyKeySchema,
  serializeTransaction,
} from "./transactions.js";

describe("transaction schemas and serializer", () => {
  const validUuidLower = "550e8400-e29b-41d4-a716-446655440000";
  const validUuidUpper = "550E8400-E29B-41D4-A716-446655440000";
  const validUuidMixed = "550e8400-E29B-41d4-A716-4466554400aa";

  it("normalizes valid RFC UUIDs (versions 1-8, variant 8/9/a/b) to lowercase", () => {
    expect(idempotencyKeySchema.parse(validUuidLower)).toBe(validUuidLower);
    expect(idempotencyKeySchema.parse(validUuidUpper)).toBe(validUuidLower);
    expect(idempotencyKeySchema.parse(validUuidMixed)).toBe(
      "550e8400-e29b-41d4-a716-4466554400aa",
    );

    // Version 7 and 8 with variant 8/9/a/b
    expect(
      idempotencyKeySchema.parse("01935a7e-8c10-7000-8000-0123456789ab"),
    ).toBe("01935a7e-8c10-7000-8000-0123456789ab");
    expect(
      idempotencyKeySchema.parse("01935A7E-8C10-8000-BFFF-0123456789AB"),
    ).toBe("01935a7e-8c10-8000-bfff-0123456789ab");
  });

  it("rejects invalid UUID forms without echoing the submitted key in error messages", () => {
    const invalidKeys: unknown[] = [
      "00000000-0000-0000-0000-000000000000", // nil UUID
      "ffffffff-ffff-ffff-ffff-ffffffffffff", // max / invalid version+variant
      `{${validUuidLower}}`, // braces
      `urn:uuid:${validUuidLower}`, // urn:uuid prefix
      "550e8400e29b41d4a716446655440000", // missing hyphens
      ` ${validUuidLower}`, // leading space
      `${validUuidLower} `, // trailing space
      `550e8400-e29b-41d4-a716- 44665544000`, // internal space
      "550e8400-e29b-41d4-a716-44665544000", // too short
      "550e8400-e29b-41d4-a716-4466554400000", // too long
      "550e8400-e29b-01d4-a716-446655440000", // version 0
      "550e8400-e29b-91d4-a716-446655440000", // version 9
      "550e8400-e29b-41d4-0716-446655440000", // invalid variant 0
      "550e8400-e29b-41d4-c716-446655440000", // invalid variant c
      "550e8400-e29b-41d4-a716-44665544000g", // non-hex
      "",
      12345,
      null,
    ];

    for (const bad of invalidKeys) {
      const parsed = idempotencyKeySchema.safeParse(bad);
      expect(parsed.success, `expected rejection for ${String(bad)}`).toBe(
        false,
      );
      if (!parsed.success) {
        const joined = parsed.error.issues.map((i) => i.message).join(" ");
        expect(joined).toBe("idempotencyKey must be a valid UUID");
        if (typeof bad === "string" && bad.length >= 6) {
          expect(joined).not.toContain(bad);
        }
      }
    }
  });

  it("validates createTransactionRequestSchema defaults, bounds, and strictness", () => {
    const schema = createTransactionRequestSchema(1_000_000);

    const parsedWalkIn = schema.parse({
      branchId: 1,
      idempotencyKey: validUuidUpper,
      doctorId: 2,
      amount: 1_000_000,
      patientSource: "clinic",
      clinicRateBp: 3000,
      paymentMethod: "cash",
    });

    expect(parsedWalkIn).toEqual({
      branchId: 1,
      idempotencyKey: validUuidLower,
      doctorId: 2,
      reservationId: null,
      amount: 1_000_000,
      patientSource: "clinic",
      clinicRateBp: 3000,
      platformRateBp: 0,
      paymentMethod: "cash",
      confirmDuplicate: false,
    });

    // Decimal, zero, negative, and over-cap amounts rejected
    for (const badAmount of [0, -1, 100.5, 250.25, 1_000_001, "500"]) {
      expect(
        schema.safeParse({
          branchId: 1,
          idempotencyKey: validUuidLower,
          doctorId: 2,
          amount: badAmount,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
        }).success,
      ).toBe(false);
    }

    // Platform rate on non-Vezeeta rejected
    const nonVezeetaPlatform = schema.safeParse({
      branchId: 1,
      idempotencyKey: validUuidLower,
      doctorId: 2,
      amount: 500,
      patientSource: "doctor_referral",
      clinicRateBp: 3000,
      platformRateBp: 500,
      paymentMethod: "card",
    });
    expect(nonVezeetaPlatform.success).toBe(false);
    if (!nonVezeetaPlatform.success) {
      expect(nonVezeetaPlatform.error.flatten().fieldErrors.platformRateBp).toBeDefined();
    }

    // Combined rates > 10000 rejected
    const over100 = schema.safeParse({
      branchId: 1,
      idempotencyKey: validUuidLower,
      doctorId: 2,
      amount: 500,
      patientSource: "vezeeta",
      clinicRateBp: 7000,
      platformRateBp: 3001,
      paymentMethod: "cash",
    });
    expect(over100.success).toBe(false);

    // confirmDuplicate: true without reservationId (omitted or null) rejected on path confirmDuplicate
    for (const resIdPayload of [{}, { reservationId: null }]) {
      const noResDup = schema.safeParse({
        branchId: 1,
        idempotencyKey: validUuidLower,
        doctorId: 2,
        ...resIdPayload,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
        confirmDuplicate: true,
      });
      expect(noResDup.success).toBe(false);
      if (!noResDup.success) {
        expect(
          noResDup.error.flatten().fieldErrors.confirmDuplicate,
        ).toBeDefined();
      }
    }

    // confirmDuplicate: false without reservationId is allowed
    expect(
      schema.safeParse({
        branchId: 1,
        idempotencyKey: validUuidLower,
        doctorId: 2,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        paymentMethod: "cash",
        confirmDuplicate: false,
      }).success,
    ).toBe(true);

    // Client-supplied split fields and unknown fields rejected
    for (const extraField of [
      { doctorRateBp: 7000 },
      { clinicAmount: 150 },
      { platformAmount: 0 },
      { doctorAmount: 350 },
      { reference: "BR1-INV-2026-0001" },
      { unknownField: "x" },
    ]) {
      expect(
        schema.safeParse({
          branchId: 1,
          idempotencyKey: validUuidLower,
          doctorId: 2,
          amount: 500,
          patientSource: "clinic",
          clinicRateBp: 3000,
          paymentMethod: "cash",
          ...extraField,
        }).success,
      ).toBe(false);
    }
  });

  it("serializes only allow-listed transaction fields without leaking extra DB columns", () => {
    const rowWithExtra = {
      id: 10,
      reference: "BR1-INV-2026-0001",
      idempotency_key: validUuidLower,
      branch_id: 1,
      doctor_id: 2,
      reservation_id: null,
      business_date: "2026-12-03",
      amount: 500,
      clinic_amount: 150,
      platform_amount: 0,
      doctor_amount: 350,
      clinic_rate_bp: 3000,
      platform_rate_bp: 0,
      doctor_rate_bp: 7000,
      patient_source: "clinic" as const,
      payment_method: "cash" as const,
      created_by: 99,
      created_at: "2026-12-03T15:00:00+02:00",
      voided_at: null,
      voided_by: null,
      void_reason: null,
      future_internal_col: "secret",
    };

    const walkInDto = serializeTransaction(rowWithExtra, null);
    expect(Object.keys(walkInDto).sort()).toEqual(
      [
        "amount",
        "branchId",
        "businessDate",
        "clinicAmount",
        "clinicRateBp",
        "createdAt",
        "doctorAmount",
        "doctorId",
        "doctorRateBp",
        "id",
        "patientSource",
        "paymentMethod",
        "platformAmount",
        "platformRateBp",
        "reference",
        "reservationDate",
        "reservationId",
        "reservationStatus",
      ].sort(),
    );
    expect(walkInDto.reservationStatus).toBeNull();
    expect(walkInDto.reservationDate).toBeNull();

    const linkedDto = serializeTransaction(
      { ...rowWithExtra, reservation_id: 42 },
      { status: "booked", date: "2026-12-05" },
    );
    expect(linkedDto.reservationId).toBe(42);
    expect(linkedDto.reservationStatus).toBe("booked");
    expect(linkedDto.reservationDate).toBe("2026-12-05");
  });
});
