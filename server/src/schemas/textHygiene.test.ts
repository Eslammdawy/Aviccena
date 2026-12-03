import { describe, expect, it } from "vitest";
import { z } from "zod";
import { doctorNameSchema, doctorSpecialtySchema } from "./doctors.js";
import { patientNameSchema } from "./reservations.js";
import { validateTextHygiene } from "./textHygiene.js";
import { voidReasonSchema } from "./transactions.js";

interface GoldenHygieneCase {
  readonly name: string;
  readonly input: string;
  readonly expectedHygieneOk: boolean;
  readonly expectedNormalized?: string;
  readonly expectedMessageSuffix?: string;
  readonly expectedValidForNameAndReason: boolean;
}

/**
 * Golden hostile-string test cases captured from the existing doctor and patient
 * schemas prior to switching them to `validateTextHygiene`.
 */
const GOLDEN_HOSTILE_CASES: readonly GoldenHygieneCase[] = [
  {
    name: "tab character",
    input: "Dr.\tAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain control characters, tabs, or line breaks",
    expectedValidForNameAndReason: false,
  },
  {
    name: "line feed",
    input: "Dr.\nAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain control characters, tabs, or line breaks",
    expectedValidForNameAndReason: false,
  },
  {
    name: "carriage return",
    input: "Dr.\rAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain control characters, tabs, or line breaks",
    expectedValidForNameAndReason: false,
  },
  {
    name: "NUL byte",
    input: "Dr.\0Ahmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain control characters, tabs, or line breaks",
    expectedValidForNameAndReason: false,
  },
  {
    name: "Unicode line separator U+2028",
    input: "Dr.\u2028Ahmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain control characters, tabs, or line breaks",
    expectedValidForNameAndReason: false,
  },
  {
    name: "Unicode paragraph separator U+2029",
    input: "Dr.\u2029Ahmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain control characters, tabs, or line breaks",
    expectedValidForNameAndReason: false,
  },
  {
    name: "bidi RLO U+202E",
    input: "Dr.\u202EAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain bidirectional control characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "bidi LRI U+2066",
    input: "Dr.\u2066Ahmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain bidirectional control characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "bidi RLM U+200F",
    input: "Dr.\u200FAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain bidirectional control characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "bidi ALM U+061C",
    input: "Dr.\u061CAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain bidirectional control characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "zero-width space U+200B",
    input: "Dr.\u200BAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain zero-width characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "zero-width non-joiner U+200C",
    input: "Dr.\u200CAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain zero-width characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "zero-width joiner U+200D",
    input: "Dr.\u200DAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain zero-width characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "word joiner U+2060",
    input: "Dr.\u2060Ahmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain zero-width characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "BOM U+FEFF",
    input: "Dr.\uFEFFAhmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "cannot contain zero-width characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "unpaired high surrogate",
    input: "Dr. Ahmed\uD800",
    expectedHygieneOk: false,
    expectedMessageSuffix: "contains invalid Unicode characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "unpaired low surrogate",
    input: "\uDC00Dr. Ahmed",
    expectedHygieneOk: false,
    expectedMessageSuffix: "contains invalid Unicode characters",
    expectedValidForNameAndReason: false,
  },
  {
    name: "non-breaking, em, and doubled spaces collapsed and trimmed",
    input: "  \u00A0Dr.  Ahmed\u00A0\u00A0\u2003Ali\u00A0 ",
    expectedHygieneOk: true,
    expectedNormalized: "Dr. Ahmed Ali",
    expectedValidForNameAndReason: true,
  },
  {
    name: "NFD combining marks normalized to NFC",
    input: "Jose\u0301 Garci\u0301a",
    expectedHygieneOk: true,
    expectedNormalized: "Jos\u00E9 Garc\u00EDa",
    expectedValidForNameAndReason: true,
  },
  {
    name: "Arabic combining diacritics preserved and normalized",
    input: "مُحَمَّد عَلِي",
    expectedHygieneOk: true,
    expectedNormalized: "مُحَمَّد عَلِي",
    expectedValidForNameAndReason: true,
  },
];

function createHygieneOnlySchema(label: string) {
  return z.string().transform((raw, ctx) => {
    const normalized = validateTextHygiene(raw, label, ctx);
    return normalized === null ? z.NEVER : normalized;
  });
}

describe("shared textHygiene helper parity against golden hostile strings", () => {
  it("produces identical outcomes and error messages across validateTextHygiene, doctorNameSchema, doctorSpecialtySchema, patientNameSchema, and voidReasonSchema", () => {
    const hygieneDoctorName = createHygieneOnlySchema("Doctor name");
    const hygieneDoctorSpecialty = createHygieneOnlySchema("Doctor specialty");
    const hygienePatientName = createHygieneOnlySchema("Patient name");
    const hygieneVoidReason = createHygieneOnlySchema("Void reason");

    for (const tc of GOLDEN_HOSTILE_CASES) {
      const doctorResult = doctorNameSchema.safeParse(tc.input);
      const specialtyResult = doctorSpecialtySchema.safeParse(tc.input);
      const patientResult = patientNameSchema.safeParse(tc.input);
      const reasonResult = voidReasonSchema.safeParse(tc.input);

      const hDoctor = hygieneDoctorName.safeParse(tc.input);
      const hSpecialty = hygieneDoctorSpecialty.safeParse(tc.input);
      const hPatient = hygienePatientName.safeParse(tc.input);
      const hReason = hygieneVoidReason.safeParse(tc.input);

      if (tc.expectedHygieneOk) {
        expect(hDoctor.success, `${tc.name} (hygiene doctor)`).toBe(true);
        expect(hSpecialty.success, `${tc.name} (hygiene specialty)`).toBe(true);
        expect(hPatient.success, `${tc.name} (hygiene patient)`).toBe(true);
        expect(hReason.success, `${tc.name} (hygiene reason)`).toBe(true);

        if (hDoctor.success) {
          expect(hDoctor.data).toBe(tc.expectedNormalized);
        }
        if (hReason.success) {
          expect(hReason.data).toBe(tc.expectedNormalized);
        }

        if (tc.expectedValidForNameAndReason) {
          expect(doctorResult.success, `${tc.name} (doctor)`).toBe(true);
          expect(specialtyResult.success, `${tc.name} (specialty)`).toBe(true);
          expect(patientResult.success, `${tc.name} (patient)`).toBe(true);
          expect(reasonResult.success, `${tc.name} (reason)`).toBe(true);

          if (doctorResult.success) {
            expect(doctorResult.data).toBe(tc.expectedNormalized);
          }
          if (specialtyResult.success) {
            expect(specialtyResult.data).toBe(tc.expectedNormalized);
          }
          if (patientResult.success) {
            expect(patientResult.data).toBe(tc.expectedNormalized);
          }
          if (reasonResult.success) {
            expect(reasonResult.data).toBe(tc.expectedNormalized);
          }
        }
      } else {
        expect(hDoctor.success, `${tc.name} (hygiene doctor fail)`).toBe(false);
        expect(hSpecialty.success, `${tc.name} (hygiene specialty fail)`).toBe(false);
        expect(hPatient.success, `${tc.name} (hygiene patient fail)`).toBe(false);
        expect(hReason.success, `${tc.name} (hygiene reason fail)`).toBe(false);

        expect(doctorResult.success, `${tc.name} (doctor fail)`).toBe(false);
        expect(specialtyResult.success, `${tc.name} (specialty fail)`).toBe(false);
        expect(patientResult.success, `${tc.name} (patient fail)`).toBe(false);
        expect(reasonResult.success, `${tc.name} (reason fail)`).toBe(false);

        if (!hDoctor.success && !doctorResult.success) {
          expect(hDoctor.error.issues.map((i) => i.message)).toEqual([
            `Doctor name ${tc.expectedMessageSuffix}`,
          ]);
          expect(doctorResult.error.issues.map((i) => i.message)).toEqual(
            hDoctor.error.issues.map((i) => i.message),
          );
        }
        if (!hSpecialty.success && !specialtyResult.success) {
          expect(hSpecialty.error.issues.map((i) => i.message)).toEqual([
            `Doctor specialty ${tc.expectedMessageSuffix}`,
          ]);
          expect(specialtyResult.error.issues.map((i) => i.message)).toEqual(
            hSpecialty.error.issues.map((i) => i.message),
          );
        }
        if (!hPatient.success && !patientResult.success) {
          expect(hPatient.error.issues.map((i) => i.message)).toEqual([
            `Patient name ${tc.expectedMessageSuffix}`,
          ]);
          expect(patientResult.error.issues.map((i) => i.message)).toEqual(
            hPatient.error.issues.map((i) => i.message),
          );
        }
        if (!hReason.success && !reasonResult.success) {
          expect(hReason.error.issues.map((i) => i.message)).toEqual([
            `Void reason ${tc.expectedMessageSuffix}`,
          ]);
          expect(reasonResult.error.issues.map((i) => i.message)).toEqual(
            hReason.error.issues.map((i) => i.message),
          );
        }
      }
    }
  });
});
