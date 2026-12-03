import { describe, expect, it } from "vitest";
import {
  createReservationRequestSchema,
  listReservationsQuerySchema,
  normalizePhone,
  patientNameSchema,
  phoneSchema,
  reservationRoomSchema,
  updateReservationStatusRequestSchema,
} from "./reservations.js";

describe("reservation shared Zod schemas and phone normalization", () => {
  describe("normalizePhone and phoneSchema", () => {
    it("normalizes all accepted representations of the same Egyptian mobile number to one canonical value", () => {
      const variants = [
        "01012345678",
        " 010 1234 5678 ",
        "010-1234-5678",
        "(010) 1234.5678",
        "+201012345678",
        "+20 101 234 5678",
        "+2001012345678",
        "0020 101 234 5678",
        "0020-010-1234-5678",
        "٠١٠١٢٣٤٥٦٧٨",
        "+٢٠١٠١٢٣٤٥٦٧٨",
        "٠٠٢٠ ١٠١ ٢٣٤ ٥٦٧٨",
        "۰۱۰۱۲۳۴۵۶۷۸",
        "\u200E010\u200F-1234-\u200B5678\uFEFF",
      ];

      for (const variant of variants) {
        expect(normalizePhone(variant), `variant=${JSON.stringify(variant)}`).toBe(
          "01012345678",
        );
        expect(phoneSchema.parse(variant)).toBe("01012345678");
      }
    });

    it("accepts all Egyptian mobile prefixes (010, 011, 012, 015) and 9/10-digit Egyptian landlines", () => {
      expect(phoneSchema.parse("01123456789")).toBe("01123456789");
      expect(phoneSchema.parse("01223456789")).toBe("01223456789");
      expect(phoneSchema.parse("01523456789")).toBe("01523456789");
      expect(phoneSchema.parse("0223456789")).toBe("0223456789");
      expect(phoneSchema.parse("+20 (02) 2345-6789")).toBe("0223456789");
      expect(phoneSchema.parse("03-456-7890")).toBe("034567890");
      expect(phoneSchema.parse("٠٣٤٥٦٧٨٩٠")).toBe("034567890");
    });

    it("accepts international E.164 numbers and normalizes 00 prefix to +", () => {
      expect(phoneSchema.parse("+44 20 7946 0958")).toBe("+442079460958");
      expect(phoneSchema.parse("0044 20 7946 0958")).toBe("+442079460958");
      expect(phoneSchema.parse("+966 50 123 4567")).toBe("+966501234567");
      expect(phoneSchema.parse("٠٠٩٦٦٥٠١٢٣٤٥٦٧")).toBe("+966501234567");
      expect(phoneSchema.parse("+12345678")).toBe("+12345678");
      expect(phoneSchema.parse("+123456789012345")).toBe("+123456789012345");
    });

    it("enforces Egyptian rules for +20 numbers without falling back to E.164", () => {
      // Valid E.164 length overall, but invalid Egyptian mobile prefix 013 and invalid length 012...
      expect(normalizePhone("+201312345678")).toBeNull();
      expect(normalizePhone("+20123456789")).toBeNull();
      expect(normalizePhone("+20001012345678")).toBeNull();
      expect(normalizePhone("00201312345678")).toBeNull();
    });

    it("rejects raw input > 40 chars, invalid characters, misplaced +, repeated digits, and empty results", () => {
      const invalidInputs = [
        "",
        "   ",
        "+",
        "00",
        "0".repeat(41),
        "01012345678".padEnd(41, " "),
        "01012345678 x12",
        "01012345678 ext 5",
        "٠١٠abc٤٥٦٧٨",
        "０１０１２３４５６７８", // full-width digits
        "010+12345678",
        "++201012345678",
        "0101234567", // too short mobile
        "010123456789", // too long mobile
        "01312345678", // invalid mobile prefix
        "01234567", // too short
        "02123456", // 8 digits landline too short
        "02123456789", // 11 digits landline too long
        "+0123456789", // E.164 country code cannot start with 0
        "+1234567", // E.164 too short (< 8 digits total after +)
        "+1234567890123456", // E.164 too long (> 15 digits)
        "+111111111", // repeated single digit
        "+999999999999",
        "0101234\n5678",
        "0101234\u00005678",
      ];

      for (const raw of invalidInputs) {
        expect(normalizePhone(raw), `raw=${JSON.stringify(raw)}`).toBeNull();
        const parsed = phoneSchema.safeParse(raw);
        expect(parsed.success, `raw=${JSON.stringify(raw)}`).toBe(false);
        if (!parsed.success) {
          const joined = parsed.error.issues.map((i) => i.message).join(" ");
          if (raw.trim().length > 0) {
            expect(joined).not.toContain(raw.trim());
          }
        }
      }
    });
  });

  describe("patientNameSchema", () => {
    it("accepts Arabic and Latin names, combining marks, valid internal tatweel, and collapses whitespace", () => {
      expect(patientNameSchema.parse("  أحمد   محمد  علي  ")).toBe("أحمد محمد علي");
      expect(patientNameSchema.parse("محمـد علي")).toBe("محمـد علي");
      expect(patientNameSchema.parse("مُحَمَّد عَلِي")).toBe("مُحَمَّد عَلِي");
      expect(patientNameSchema.parse("  Jean-Luc   O'Connor  ")).toBe(
        "Jean-Luc O'Connor",
      );
      expect(patientNameSchema.parse("Dr. Sara’s Child")).toBe("Dr. Sara’s Child");
    });

    it("rejects digits, parentheses, controls, bidi/zero-width, invalid tatweel, and out-of-range lengths without echoing input", () => {
      const invalidNames = [
        "A",
        "أ",
        "  .  ",
        "Ahmed 2",
        "أحمد ٣",
        "Ahmed (VIP)",
        "Ahmed\nAli",
        "Ahmed\tAli",
        "Ahmed\u200FAli",
        "Ahmed\u200BAli",
        "ـأحمد",
        "أحمدـ",
        "أحمــد",
        "A".repeat(101),
        "Bad\uD800Name",
      ];

      for (const raw of invalidNames) {
        const parsed = patientNameSchema.safeParse(raw);
        expect(parsed.success, `raw=${JSON.stringify(raw)}`).toBe(false);
        if (!parsed.success) {
          const msg = parsed.error.issues.map((i) => i.message).join(" ");
          expect(msg).not.toContain("Ahmed");
          expect(msg).not.toContain("أحمد");
        }
      }
    });
  });

  describe("reservationRoomSchema", () => {
    it("accepts null, normalizes Arabic-Indic digits and spaces, and rejects blank or invalid rooms", () => {
      expect(reservationRoomSchema.parse(null)).toBeNull();
      expect(reservationRoomSchema.parse("  Room   ٣  ")).toBe("Room 3");
      expect(reservationRoomSchema.parse("غرفة  ٢ - ب")).toBe("غرفة 2 - ب");
      expect(reservationRoomSchema.parse("Suite #10 (Floor 2/A)")).toBe(
        "Suite #10 (Floor 2/A)",
      );

      for (const bad of ["", "   ", "R".repeat(51), "Room\n1", "Room\u200E1", "Room$1"]) {
        expect(reservationRoomSchema.safeParse(bad).success, `bad=${bad}`).toBe(
          false,
        );
      }
    });
  });

  describe("request and query schemas", () => {
    it("rejects unknown fields and invalid query/body payloads", () => {
      expect(
        listReservationsQuerySchema.safeParse({
          branchId: "1",
          date: "2026-12-03",
          doctorId: "2",
          status: "booked",
        }).success,
      ).toBe(true);

      expect(
        listReservationsQuerySchema.safeParse({
          branchId: "1",
          date: ["2026-12-03", "2026-12-04"],
        }).success,
      ).toBe(false);

      expect(
        listReservationsQuerySchema.safeParse({
          branchId: "1",
          extra: "nope",
        }).success,
      ).toBe(false);

      const created = createReservationRequestSchema.parse({
        branchId: 1,
        doctorId: 2,
        patientName: "  فاطمة  الزهراء ",
        phone: "+٢٠١٠١٢٣٤٥٦٧٨",
        date: "2026-12-03",
        time: "14:30",
      });
      expect(created).toEqual({
        branchId: 1,
        doctorId: 2,
        patientName: "فاطمة الزهراء",
        phone: "01012345678",
        date: "2026-12-03",
        time: "14:30",
        room: null,
      });

      expect(
        createReservationRequestSchema.safeParse({
          branchId: 1,
          doctorId: 2,
          patientName: "Sara Ali",
          phone: "01012345678",
          date: "2026-12-03",
          time: "14:30",
          status: "completed",
        }).success,
      ).toBe(false);

      expect(
        updateReservationStatusRequestSchema.safeParse({
          branchId: 1,
          status: "completed",
          room: "Room 2",
        }).success,
      ).toBe(false);
    });
  });
});
