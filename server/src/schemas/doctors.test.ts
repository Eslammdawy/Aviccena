import { describe, expect, it } from "vitest";
import { SEED_BRANCHES } from "../db/seeder.js";
import { doctorNameSchema, doctorSpecialtySchema } from "./doctors.js";

describe("doctor Zod schemas", () => {
  it("accepts Arabic names with and without diacritics, Latin names with accents, and 'Dr. Ahmed Ali'", () => {
    expect(doctorNameSchema.parse("Dr. Ahmed Ali")).toBe("Dr. Ahmed Ali");
    expect(doctorNameSchema.parse("د. أحمد علي")).toBe("د. أحمد علي");
    expect(doctorNameSchema.parse("د. مُحَمَّد عَبدُالله")).toBe(
      "د. مُحَمَّد عَبدُالله",
    );
    expect(doctorNameSchema.parse("Dr. José García-O'Connor (Demo)")).toBe(
      "Dr. José García-O'Connor (Demo)",
    );
    expect(doctorNameSchema.parse("Dr. Sarah O\u2019Connor")).toBe(
      "Dr. Sarah O\u2019Connor",
    );
    // NFD decomposed accent normalizes to NFC
    const nfd = "Jose\u0301 Garci\u0301a";
    expect(doctorNameSchema.parse(nfd)).toBe(nfd.normalize("NFC"));
  });

  it("allows internal non-repeated tatweel between letters and rejects invalid tatweel placement", () => {
    expect(doctorNameSchema.parse("د. مـحمد")).toBe("د. مـحمد");
    expect(doctorNameSchema.parse("مَـحَمَّد")).toBe("مَـحَمَّد");

    expect(doctorNameSchema.safeParse("مــحمد").success).toBe(false);
    expect(doctorNameSchema.safeParse("ـمحمد").success).toBe(false);
    expect(doctorNameSchema.safeParse("محمدـ").success).toBe(false);
    expect(doctorNameSchema.safeParse("مـ ح").success).toBe(false);
  });

  it("trims and collapses double and non-breaking spaces into single ASCII spaces", () => {
    expect(
      doctorNameSchema.parse("  \u00A0Dr.  Ahmed\u00A0\u00A0\u2003Ali\u00A0 "),
    ).toBe("Dr. Ahmed Ali");
    expect(
      doctorSpecialtySchema.parse("  Internal\u00A0\u00A0Medicine  "),
    ).toBe("Internal Medicine");
  });

  it("validates all demo seed doctors and specialties (including '(Demo)' suffix)", () => {
    for (const branch of SEED_BRANCHES) {
      for (const doctor of branch.doctors) {
        expect(doctorNameSchema.parse(doctor.name)).toBe(doctor.name);
        expect(doctorSpecialtySchema.parse(doctor.specialty)).toBe(
          doctor.specialty,
        );
      }
    }
  });

  it("enforces exact 2..100 Unicode code point length boundaries after normalization", () => {
    expect(doctorNameSchema.safeParse("Al").success).toBe(true);
    expect(doctorNameSchema.safeParse("A".repeat(100)).success).toBe(true);
    expect(doctorNameSchema.safeParse("A").success).toBe(false);
    expect(doctorNameSchema.safeParse("  A  ").success).toBe(false);
    expect(doctorNameSchema.safeParse("A".repeat(101)).success).toBe(false);

    // Extra spaces that collapse down to <= 100 code points are accepted
    expect(doctorNameSchema.parse(`  ${"A".repeat(50)}   ${"B".repeat(49)}  `)).toBe(
      `${"A".repeat(50)} ${"B".repeat(49)}`,
    );

    expect(doctorSpecialtySchema.safeParse("EN").success).toBe(true);
    expect(doctorSpecialtySchema.safeParse("E".repeat(100)).success).toBe(true);
    expect(doctorSpecialtySchema.safeParse("E").success).toBe(false);
    expect(doctorSpecialtySchema.safeParse("E".repeat(101)).success).toBe(false);
  });

  it("rejects tabs, line breaks, control chars, bidi controls, zero-width chars, and unpaired surrogates", () => {
    const invalidInputs = [
      "Dr.\tAhmed",
      "Dr.\nAhmed",
      "Dr.\rAhmed",
      "Dr.\u2028Ahmed",
      "Dr.\u2029Ahmed",
      "Dr.\0Ahmed",
      "Dr.\u202EAhmed",
      "Dr.\u2066Ahmed",
      "Dr.\u200FAhmed",
      "Dr.\u061CAhmed",
      "Dr.\u200BAhmed",
      "Dr.\u200CAhmed",
      "Dr.\u200DAhmed",
      "Dr.\u2060Ahmed",
      "Dr.\uFEFFAhmed",
      "Dr. Ahmed\uD800",
      "\uDC00Dr. Ahmed",
    ];

    for (const bad of invalidInputs) {
      expect(doctorNameSchema.safeParse(bad).success).toBe(false);
      expect(doctorSpecialtySchema.safeParse(bad).success).toBe(false);
    }
  });

  it("rejects digits (ASCII and Arabic-Indic) and punctuation-only strings", () => {
    const invalidInputs = [
      "1234",
      "Dr. Ahmed 2",
      "د. أحمد ١",
      "...",
      "-- --",
      "()",
      "/",
      "&,",
    ];

    for (const bad of invalidInputs) {
      expect(doctorNameSchema.safeParse(bad).success).toBe(false);
      expect(doctorSpecialtySchema.safeParse(bad).success).toBe(false);
    }
  });

  it("allows '/', '&', and ',' in specialty while rejecting them in doctor name", () => {
    expect(doctorSpecialtySchema.parse("OB / GYN, Fertility & Surgery")).toBe(
      "OB / GYN, Fertility & Surgery",
    );
    expect(doctorSpecialtySchema.parse("أنف, أذن وحنجرة / جراحة")).toBe(
      "أنف, أذن وحنجرة / جراحة",
    );

    expect(doctorNameSchema.safeParse("Dr. Ali / ENT").success).toBe(false);
    expect(doctorNameSchema.safeParse("Dr. Ali & Co").success).toBe(false);
    expect(doctorNameSchema.safeParse("Dr. Ali, MD").success).toBe(false);
  });
});
