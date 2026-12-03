import { describe, expect, it } from "vitest";
import {
  createTransactionRequestSchema,
  idempotencyKeySchema,
  MAX_VOID_REASON_CODE_POINTS,
  MIN_VOID_REASON_CODE_POINTS,
  serializeTransaction,
  serializeVoidedTransaction,
  voidReasonSchema,
  voidTransactionRequestSchema,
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

  it("validates voidReasonSchema boundaries, normalization, digit runs, and hygiene rules without echoing input", () => {
    expect(MIN_VOID_REASON_CODE_POINTS).toBe(5);
    expect(MAX_VOID_REASON_CODE_POINTS).toBe(200);

    // Exact boundaries: 4 (fail), 5 (pass), 200 (pass), 201 (fail), including astral emoji code points
    expect(voidReasonSchema.safeParse("abcd").success).toBe(false);
    expect(voidReasonSchema.parse("abcde")).toBe("abcde");
    expect(voidReasonSchema.parse("a".repeat(200))).toBe("a".repeat(200));
    expect(voidReasonSchema.safeParse("a".repeat(201)).success).toBe(false);

    // Astral emoji counts as 1 Unicode code point (not 2 UTF-16 code units)
    const fourCodePointsWithEmoji = "abc😀";
    expect(fourCodePointsWithEmoji.length).toBe(5);
    expect(voidReasonSchema.safeParse(fourCodePointsWithEmoji).success).toBe(false);
    const fiveCodePointsWithEmoji = "abcd😀";
    expect(fiveCodePointsWithEmoji.length).toBe(6);
    expect(voidReasonSchema.parse(fiveCodePointsWithEmoji)).toBe("abcd😀");
    expect(voidReasonSchema.parse(`${"a".repeat(199)}😀`)).toBe(
      `${"a".repeat(199)}😀`,
    );
    expect(voidReasonSchema.safeParse(`${"a".repeat(200)}😀`).success).toBe(false);

    // Arabic and English reasons with digits, punctuation, and emoji
    expect(
      voidReasonSchema.parse("Wrong amount – charged 350 instead of 250"),
    ).toBe("Wrong amount – charged 350 instead of 250");
    expect(
      voidReasonSchema.parse("خطأ في المبلغ — تم تسجيل ٣٥٠ بدلاً من ٢٥٠"),
    ).toBe("خطأ في المبلغ — تم تسجيل ٣٥٠ بدلاً من ٢٥٠");
    expect(voidReasonSchema.parse("Duplicate bill 🔁")).toBe("Duplicate bill 🔁");

    // Spaces collapsed, trimmed, NFC normalized, and counted AFTER normalization
    const padded = `  \u00A0${"a".repeat(100)}\u00A0\u2003  ${"b".repeat(99)}\u00A0 `;
    expect(voidReasonSchema.parse(padded)).toBe(
      `${"a".repeat(100)} ${"b".repeat(99)}`,
    );
    expect(voidReasonSchema.safeParse("   abc   ").success).toBe(false);
    expect(voidReasonSchema.parse("  ab\u00A0\u00A0cd  ")).toBe("ab cd");
    expect(voidReasonSchema.parse("Jose\u0301 voided")).toBe("Jos\u00E9 voided");

    // Digits-only (ASCII, Arabic-Indic, Extended Arabic-Indic), symbols-only, emoji-only -> rejected
    const nonWordReasons = [
      "12345",
      "12-34-56",
      "١٢٣٤٥",
      "١٢/٣٤٥",
      "۱۲۳۴۵",
      "-----",
      "!@#$%^&*",
      "😀😁😂😃😄",
      "αβγδε", // non-Arabic/Latin script only
    ];
    for (const bad of nonWordReasons) {
      const parsed = voidReasonSchema.safeParse(bad);
      expect(parsed.success, `expected rejection for ${bad}`).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.map((i) => i.message).join(" ")).not.toContain(
          bad,
        );
      }
    }

    // 7 consecutive digits allowed vs 8+ consecutive digits rejected in every digit system & mixed
    expect(voidReasonSchema.parse("Invoice 1234567 error")).toBe(
      "Invoice 1234567 error",
    );
    expect(voidReasonSchema.parse("فاتورة ١٢٣٤٥٦٧ خطأ")).toBe(
      "فاتورة ١٢٣٤٥٦٧ خطأ",
    );
    expect(voidReasonSchema.parse("فاتورة ۱۲۳۴۵۶۷ خطأ")).toBe(
      "فاتورة ۱۲۳۴۵۶۷ خطأ",
    );

    const phoneLikeReasons = [
      "Call 01012345",
      "Phone 12345678901",
      "اتصال ٠١٠١٢٣٤٥",
      "اتصال ۰۱۲۳۴۵۶۷",
      "Mixed 1234٥٦٧٨ note",
    ];
    for (const bad of phoneLikeReasons) {
      const parsed = voidReasonSchema.safeParse(bad);
      expect(parsed.success, `expected phone-run rejection for ${bad}`).toBe(false);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => i.message).join(" ");
        expect(msg).toBe("Describe the reason in words, without phone numbers");
        expect(msg).not.toContain(bad);
      }
    }

    // Control, tab, newline, U+2028/2029, bidi, zero-width, unpaired surrogate -> rejected
    const hostileReasons = [
      "Wrong\tamount",
      "Wrong\namount",
      "Wrong\ramount",
      "Wrong\u0000amount",
      "Wrong\u2028amount",
      "Wrong\u2029amount",
      "Wrong\u202Eamount",
      "Wrong\u2066amount",
      "Wrong\u200Famount",
      "Wrong\u061Camount",
      "Wrong\u200Bamount",
      "Wrong\u200Camount",
      "Wrong\u200Damount",
      "Wrong\u2060amount",
      "Wrong\uFEFFamount",
      "Wrong amount\uD800",
      "\uDC00Wrong amount",
    ];
    for (const bad of hostileReasons) {
      const parsed = voidReasonSchema.safeParse(bad);
      expect(parsed.success, `expected hygiene rejection for ${JSON.stringify(bad)}`).toBe(
        false,
      );
      if (!parsed.success) {
        expect(parsed.error.issues.map((i) => i.message).join(" ")).not.toContain(
          bad,
        );
      }
    }
  });

  it("validates voidTransactionRequestSchema strictness and serializes only id, reference, and voidedAt", () => {
    const parsed = voidTransactionRequestSchema.parse({
      branchId: 1,
      reason: "  Wrong   amount  entered  ",
    });
    expect(parsed).toEqual({
      branchId: 1,
      reason: "Wrong amount entered",
    });

    const missingReason = voidTransactionRequestSchema.safeParse({ branchId: 1 });
    expect(missingReason.success).toBe(false);
    if (!missingReason.success) {
      expect(missingReason.error.flatten().fieldErrors.reason).toBeDefined();
    }

    const unknownField = voidTransactionRequestSchema.safeParse({
      branchId: 1,
      reason: "Wrong amount entered",
      extra: "nope",
    });
    expect(unknownField.success).toBe(false);

    const rowWithSensitiveExtras = {
      id: 42,
      reference: "BR1-INV-2026-0007",
      voided_at: "2026-12-03T16:10:00+02:00",
      voided_by: 99,
      void_reason: "Secret internal void reason",
      amount: 500,
      branch_id: 1,
      idempotency_key: validUuidLower,
    };

    const voidResponse = serializeVoidedTransaction(rowWithSensitiveExtras);
    expect(Object.keys(voidResponse)).toEqual(["transaction"]);
    expect(Object.keys(voidResponse.transaction).sort()).toEqual([
      "id",
      "reference",
      "voidedAt",
    ]);
    expect(voidResponse).toEqual({
      transaction: {
        id: 42,
        reference: "BR1-INV-2026-0007",
        voidedAt: "2026-12-03T16:10:00+02:00",
      },
    });
  });
});
