import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type Database from "better-sqlite3";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it } from "vitest";
import { createErrorHandler } from "../middleware/errorHandler.js";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";
import {
  type GeneratedReservationReference,
  generateReservationReference,
  insertReservation,
} from "./reservations.js";
import { runImmediateTransaction } from "./transactions.js";

const T0 = "2026-11-29T10:00:00+02:00";

interface BaseFixture {
  db: Database.Database;
  dbPath: string;
  br1Id: number;
  br2Id: number;
  maiId: number;
  docBr1Id: number;
  docBr2Id: number;
  docMaiId: number;
  userId: number;
}

describe("Reservation reference generation, immediate transactions, and insertReservation", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];
  const activeWorkers = new Set<Worker>();

  afterEach(async () => {
    await Promise.allSettled(
      Array.from(activeWorkers).map((worker) => worker.terminate()),
    );
    activeWorkers.clear();
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        try {
          db.close();
        } catch {
          // Best-effort cleanup so temp dirs can still be removed.
        }
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-res-ref-"));
    tempDirs.push(dir);
    return dir;
  }

  function setupMigratedFixture(options?: {
    br1Code?: string;
    br2Code?: string;
    maiCode?: string;
  }): BaseFixture {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "clinic.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const insertBranch = db.prepare(
      "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
    );
    const br1Id = Number(
      insertBranch.run(options?.br1Code ?? "BR1", "Downtown", T0, T0).lastInsertRowid,
    );
    const br2Id = Number(
      insertBranch.run(options?.br2Code ?? "BR2", "Westbay", T0, T0).lastInsertRowid,
    );
    const maiId = Number(
      insertBranch.run(options?.maiCode ?? "MAI", "Maadi", T0, T0).lastInsertRowid,
    );

    const userId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES ('mgr_test', 'Manager Test', 'hash', 'manager', NULL, ?, ?)`,
        )
        .run(T0, T0).lastInsertRowid,
    );

    const insertDoctor = db.prepare(
      "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
    );
    const docBr1Id = Number(
      insertDoctor.run(br1Id, "Dr. One", "Cardiology", T0, T0).lastInsertRowid,
    );
    const docBr2Id = Number(
      insertDoctor.run(br2Id, "Dr. Two", "Dermatology", T0, T0).lastInsertRowid,
    );
    const docMaiId = Number(
      insertDoctor.run(maiId, "Dr. Three", "Pediatrics", T0, T0).lastInsertRowid,
    );

    return {
      db,
      dbPath,
      br1Id,
      br2Id,
      maiId,
      docBr1Id,
      docBr2Id,
      docMaiId,
      userId,
    };
  }

  function setupPre007DbWithInvalidBranchCode(badCode: string): {
    db: Database.Database;
    branchId: number;
  } {
    const dir = makeTempDir();
    const migrationsDir = path.join(dir, "migrations");
    fs.mkdirSync(migrationsDir, { recursive: true });
    const defaultDir = resolveDefaultMigrationsDir();

    for (const file of [
      "001_business_tables.sql",
      "002_prevent_reservation_delete.sql",
      "003_user_branches.sql",
      "004_sessions.sql",
      "005_user_management_guards.sql",
      "006_doctor_guards.sql",
    ]) {
      fs.copyFileSync(path.join(defaultDir, file), path.join(migrationsDir, file));
    }

    const db = openDatabase(path.join(dir, "pre007.sqlite"));
    openDbs.push(db);
    runMigrations(db, migrationsDir);

    const branchId = Number(
      db
        .prepare("INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, 'Bad Branch', ?, ?)")
        .run(badCode, T0, T0).lastInsertRowid,
    );

    return { db, branchId };
  }

  it("formats {CODE}-YYYY-NNNN without double BR, normalizes lowercase/mixed-case ASCII codes, pads to 4 digits, and continues past 9999", () => {
    const { db, br1Id, br2Id, maiId, docBr1Id, docBr2Id, docMaiId, userId } =
      setupMigratedFixture({ br1Code: "br1", br2Code: "Br2", maiCode: "MAI" });

    const fixedNow = () => new Date("2026-06-15T12:00:00Z");

    // br1 -> BR1-2026-0001 (no double BR, always uppercase)
    const r1 = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
      expect(gen.reference).toBe("BR1-2026-0001");
      expect(gen.reference.startsWith("BRBR")).toBe(false);
      expect(gen.year).toBe(2026);
      expect(gen.number).toBe(1);
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Patient A",
        phone: "01000000001",
        date: "2026-06-20",
        time: "10:00",
        createdBy: userId,
      });
    });
    expect(r1.reference).toBe("BR1-2026-0001");

    // Second booking in br1 -> BR1-2026-0002
    const r2 = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Patient B",
        phone: "01000000002",
        date: "2026-06-20",
        time: "10:30",
        createdBy: userId,
      });
    });
    expect(r2.reference).toBe("BR1-2026-0002");

    // Mixed-case Br2 -> BR2-2026-0001
    const rBr2 = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, { branchId: br2Id, now: fixedNow });
      return insertReservation(db, gen, {
        branchId: br2Id,
        doctorId: docBr2Id,
        patientName: "Patient C",
        phone: "01000000003",
        date: "2026-06-20",
        time: "11:00",
        createdBy: userId,
      });
    });
    expect(rBr2.reference).toBe("BR2-2026-0001");

    // MAI -> MAI-2026-0001
    const rMai = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, { branchId: maiId, now: fixedNow });
      return insertReservation(db, gen, {
        branchId: maiId,
        doctorId: docMaiId,
        patientName: "Patient D",
        phone: "01000000004",
        date: "2026-06-20",
        time: "11:30",
        createdBy: userId,
      });
    });
    expect(rMai.reference).toBe("MAI-2026-0001");

    // Seed counter to 9998 and verify 9999 -> 10000 -> 10001
    db.prepare(
      "UPDATE counters SET last_number = 9998 WHERE branch_id = ? AND entity = 'reservation' AND year = 2026",
    ).run(br1Id);

    const pastFourDigits = ["BR1-2026-9999", "BR1-2026-10000", "BR1-2026-10001"];
    for (let i = 0; i < pastFourDigits.length; i += 1) {
      const res = runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        return insertReservation(db, gen, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: `Patient ${i}`,
          phone: `0100000010${i}`,
          date: "2026-06-21",
          time: `1${i}:00`,
          createdBy: userId,
        });
      });
      expect(res.reference).toBe(pastFourDigits[i]);
    }
  });

  it("uses the Africa/Cairo creation instant once for year, counter, reference, created_at, and updated_at, rolling over at Cairo midnight", () => {
    const { db, br1Id, docBr1Id, userId } = setupMigratedFixture();

    // 2026-12-31T23:59:59+02:00 === 2026-12-31T21:59:59Z === 2026-12-31T16:59:59-05:00 === 2027-01-01T06:59:59+09:00
    const beforeMidnightUtc = new Date("2026-12-31T21:59:59Z");
    const beforeMidnightEst = new Date("2026-12-31T16:59:59-05:00");
    const beforeMidnightJst = new Date("2027-01-01T06:59:59+09:00");
    expect(beforeMidnightEst.getTime()).toBe(beforeMidnightUtc.getTime());
    expect(beforeMidnightJst.getTime()).toBe(beforeMidnightUtc.getTime());

    // 1 second later: 2027-01-01T00:00:00+02:00 === 2026-12-31T22:00:00Z === 2026-12-31T17:00:00-05:00
    const atMidnightUtc = new Date("2026-12-31T22:00:00Z");
    const atMidnightEst = new Date("2026-12-31T17:00:00-05:00");
    expect(atMidnightEst.getTime()).toBe(atMidnightUtc.getTime());

    // Spy clock: ensure now() is called exactly once per generateReservationReference
    let clockCalls = 0;
    const singleReadClock = () => {
      clockCalls += 1;
      return beforeMidnightJst; // expressed in +09:00 (already 2027 in Tokyo, still 2026 in Cairo!)
    };

    // Booking made in Dec 2026 Cairo time for a Jan 2027 appointment keeps 2026 in the reference
    const decBooking = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, {
        branchId: br1Id,
        now: singleReadClock,
      });
      expect(clockCalls).toBe(1);
      expect(gen.year).toBe(2026);
      expect(gen.createdAt).toBe("2026-12-31T23:59:59+02:00");
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "New Year Eve Patient",
        phone: "01000000010",
        date: "2027-01-15",
        time: "09:00",
        room: "Room A",
        createdBy: userId,
      });
    });
    expect(decBooking.reference).toBe("BR1-2026-0001");
    expect(clockCalls).toBe(1);

    const decRow = db
      .prepare("SELECT reference, date, status, created_at, updated_at FROM reservations WHERE id = ?")
      .get(decBooking.id) as {
      reference: string;
      date: string;
      status: string;
      created_at: string;
      updated_at: string;
    };
    expect(decRow).toEqual({
      reference: "BR1-2026-0001",
      date: "2027-01-15",
      status: "booked",
      created_at: "2026-12-31T23:59:59+02:00",
      updated_at: "2026-12-31T23:59:59+02:00",
    });

    // Equivalent instant in -05:00 increments 2026 counter to 0002
    const decBooking2 = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, {
        branchId: br1Id,
        now: () => beforeMidnightEst,
      });
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "New Year Eve Patient 2",
        phone: "01000000011",
        date: "2027-01-15",
        time: "09:30",
        createdBy: userId,
      });
    });
    expect(decBooking2.reference).toBe("BR1-2026-0002");

    // 1 second later (Cairo 00:00:00 on 2027-01-01): rolls over to 2027 and restarts at 0001
    const janBooking = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, {
        branchId: br1Id,
        now: () => atMidnightEst,
      });
      expect(gen.year).toBe(2027);
      expect(gen.createdAt).toBe("2027-01-01T00:00:00+02:00");
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "New Year Day Patient",
        phone: "01000000012",
        date: "2027-01-15",
        time: "10:00",
        createdBy: userId,
      });
    });
    expect(janBooking.reference).toBe("BR1-2027-0001");

    const janRow = db
      .prepare("SELECT created_at, updated_at FROM reservations WHERE id = ?")
      .get(janBooking.id) as { created_at: string; updated_at: string };
    expect(janRow).toEqual({
      created_at: "2027-01-01T00:00:00+02:00",
      updated_at: "2027-01-01T00:00:00+02:00",
    });

    // Summer DST (+03:00) formatting
    const summerBooking = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, {
        branchId: br1Id,
        now: () => new Date("2027-07-10T10:15:00Z"),
      });
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Summer Patient",
        phone: "01000000013",
        date: "2027-07-10",
        time: "13:30",
        createdBy: userId,
      });
    });
    expect(summerBooking.reference).toBe("BR1-2027-0002");
    const summerRow = db
      .prepare("SELECT created_at, updated_at FROM reservations WHERE id = ?")
      .get(summerBooking.id) as { created_at: string; updated_at: string };
    expect(summerRow).toEqual({
      created_at: "2027-07-10T13:15:00+03:00",
      updated_at: "2027-07-10T13:15:00+03:00",
    });
  });

  it("isolates counters independently per branch and per year", () => {
    const { db, br1Id, br2Id, docBr1Id, docBr2Id, userId } = setupMigratedFixture();
    const y2026 = () => new Date("2026-12-31T21:59:59Z");
    const y2027 = () => new Date("2026-12-31T22:00:00Z");

    const refs: string[] = [];
    const sequence: Array<[number, number, () => Date, string]> = [
      [br1Id, docBr1Id, y2026, "10:00"],
      [br2Id, docBr2Id, y2026, "10:00"],
      [br1Id, docBr1Id, y2026, "10:30"],
      [br2Id, docBr2Id, y2026, "10:30"],
      [br1Id, docBr1Id, y2027, "11:00"],
      [br2Id, docBr2Id, y2027, "11:00"],
    ];

    for (let i = 0; i < sequence.length; i += 1) {
      const [branchId, doctorId, nowFn, time] = sequence[i]!;
      const res = runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, { branchId, now: nowFn });
        return insertReservation(db, gen, {
          branchId,
          doctorId,
          patientName: `Patient ${i}`,
          phone: `0100000020${i}`,
          date: "2027-01-02",
          time,
          createdBy: userId,
        });
      });
      refs.push(res.reference);
    }

    expect(refs).toEqual([
      "BR1-2026-0001",
      "BR2-2026-0001",
      "BR1-2026-0002",
      "BR2-2026-0002",
      "BR1-2027-0001",
      "BR2-2027-0001",
    ]);
  });

  it("refuses unknown, invalid, or malformed stored branch codes with generic errors containing no raw code data (500 INTERNAL_ERROR via errorHandler)", () => {
    const { db, br1Id } = setupMigratedFixture();
    const fixedNow = () => new Date("2026-12-03T10:00:00Z");

    // Unknown branchId and invalid branchId values
    for (const badId of [999999, 0, -1, 1.5, Number.NaN]) {
      expect(() =>
        runImmediateTransaction(db, () =>
          generateReservationReference(db, { branchId: badId, now: fixedNow }),
        ),
      ).toThrow();
    }
    expect(
      db.prepare("SELECT COUNT(*) AS cnt FROM counters WHERE branch_id = ?").get(br1Id),
    ).toEqual({ cnt: 0 });

    // Stored invalid branch codes (pre-007 database) must be refused without leaking raw code
    for (const badCode of ["A", "BR-1", "\u00DF1", "\u0412R1", "BR\uFF11"]) {
      const { db: preDb, branchId } = setupPre007DbWithInvalidBranchCode(badCode);

      let caught: unknown;
      try {
        runImmediateTransaction(preDb, () =>
          generateReservationReference(preDb, { branchId, now: fixedNow }),
        );
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(Error);
      const errObj = caught as Error;
      expect(errObj.message).toBe("Branch code is invalid for reservation reference generation");
      expect(errObj.message).not.toContain(badCode);

      // Passing the thrown error through Express errorHandler produces generic 500 and logs without raw code
      const loggedLines: string[] = [];
      const handler = createErrorHandler({
        logError: (line) => {
          loggedLines.push(line);
        },
      });
      let statusCode = 0;
      let jsonBody: unknown;
      const mockReq = {
        method: "POST",
        originalUrl: "/api/reservations",
        url: "/api/reservations",
      } as Request;
      const mockRes = {
        headersSent: false,
        locals: {},
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(body: unknown) {
          jsonBody = body;
          return this;
        },
      } as unknown as Response;

      handler(errObj, mockReq, mockRes, () => {});

      expect(statusCode).toBe(500);
      expect(jsonBody).toEqual({
        error: {
          code: "INTERNAL_ERROR",
          message: "Internal server error",
        },
      });
      expect(loggedLines).toHaveLength(1);
      const firstLogLine = loggedLines[0]?.split("\n")[0] ?? "";
      expect(firstLogLine).not.toContain(badCode);
      if (badCode.length > 1) {
        expect(loggedLines[0]).not.toContain(badCode);
      }
    }
  });

  it("enforces runImmediateTransaction boundaries: rejects outside tx, deferred BEGIN, nesting, and async callbacks", async () => {
    const { db, br1Id, docBr1Id, userId } = setupMigratedFixture();
    const fixedNow = () => new Date("2026-12-03T10:00:00Z");

    // Outside any transaction
    expect(() =>
      generateReservationReference(db, { branchId: br1Id, now: fixedNow }),
    ).toThrow(
      /runImmediateTransaction/i,
    );

    // Inside deferred BEGIN (must be rejected because write lock is not guaranteed up front)
    db.exec("BEGIN");
    try {
      expect(() =>
        generateReservationReference(db, { branchId: br1Id, now: fixedNow }),
      ).toThrow(
        /runImmediateTransaction/i,
      );
      expect(() =>
        runImmediateTransaction(db, () => "nested-in-deferred"),
      ).toThrow(/Nested transactions are not allowed/i);
    } finally {
      if (db.inTransaction) {
        db.exec("ROLLBACK");
      }
    }

    // Inside better-sqlite3 db.transaction() (deferred by default)
    const deferredTx = db.transaction(() => {
      generateReservationReference(db, { branchId: br1Id, now: fixedNow });
    });
    expect(() => deferredTx()).toThrow(/runImmediateTransaction/i);

    // Nested runImmediateTransaction inside runImmediateTransaction throws without corrupting outer tx
    const outerResult = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, {
        branchId: br1Id,
        now: fixedNow,
      });
      expect(() =>
        runImmediateTransaction(db, () => "inner"),
      ).toThrow(/Nested transactions are not allowed/i);
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Outer Still Valid",
        phone: "01000000099",
        date: "2026-12-03",
        time: "10:00",
        createdBy: userId,
      });
    });
    expect(outerResult.reference).toBe("BR1-2026-0001");

    // Async callback is rejected synchronously and rolls back pre-await mutations
    expect(() =>
      runImmediateTransaction(db, (async () => {
        generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        await Promise.resolve();
        return "async";
      }) as unknown as () => string),
    ).toThrow(/must not return a Promise/i);
    expect(db.inTransaction).toBe(false);

    // Counter must still be 1 (the async attempt rolled back)
    const counterRow = db
      .prepare(
        "SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'reservation' AND year = ?",
      )
      .get(br1Id, 2026) as { last_number: number } | undefined;
    expect(counterRow?.last_number).toBe(1);
  });

  it("protects insertReservation against hand-built fakes, reuse, wrong branch, wrong transaction, outside tx, and extra fields", () => {
    const { db, br1Id, br2Id, docBr1Id, userId } = setupMigratedFixture();
    const fixedNow = () => new Date("2026-12-03T10:00:00Z");

    // Outside transaction
    const fakeRef = {
      reference: "BR1-2026-0001",
      createdAt: "2026-12-03T12:00:00+02:00",
      year: 2026,
      number: 1,
    } as unknown as GeneratedReservationReference;

    expect(() =>
      insertReservation(db, fakeRef, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Fake",
        phone: "0100",
        date: "2026-12-03",
        time: "10:00",
        createdBy: userId,
      }),
    ).toThrow(/runImmediateTransaction/i);

    // Inside deferred BEGIN
    db.exec("BEGIN");
    try {
      expect(() =>
        insertReservation(db, fakeRef, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: "Fake",
          phone: "0100",
          date: "2026-12-03",
          time: "10:00",
          createdBy: userId,
        }),
      ).toThrow(/runImmediateTransaction/i);
    } finally {
      if (db.inTransaction) {
        db.exec("ROLLBACK");
      }
    }

    // Hand-built fake object inside runImmediateTransaction
    expect(() =>
      runImmediateTransaction(db, () =>
        insertReservation(db, fakeRef, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: "Fake",
          phone: "0100",
          date: "2026-12-03",
          time: "10:00",
          createdBy: userId,
        }),
      ),
    ).toThrow(/Invalid generated reservation reference/i);

    // Wrong branchId
    expect(() =>
      runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        return insertReservation(db, gen, {
          branchId: br2Id,
          doctorId: docBr1Id,
          patientName: "Wrong Branch",
          phone: "0100",
          date: "2026-12-03",
          time: "10:00",
          createdBy: userId,
        });
      }),
    ).toThrow(/branchId does not match/i);

    // Extra forbidden fields (reference, createdAt, created_at, updatedAt, updated_at, status)
    for (const extraKey of [
      "reference",
      "createdAt",
      "created_at",
      "updatedAt",
      "updated_at",
      "status",
    ]) {
      expect(() =>
        runImmediateTransaction(db, () => {
          const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
          return insertReservation(db, gen, {
            branchId: br1Id,
            doctorId: docBr1Id,
            patientName: "Extra Field",
            phone: "0100",
            date: "2026-12-03",
            time: "10:00",
            createdBy: userId,
            [extraKey]: "tampered",
          } as Parameters<typeof insertReservation>[2]);
        }),
      ).toThrow(new RegExp(`does not accept field "${extraKey}"`));
    }

    // Reusing the same generated object inside the same transaction fails
    expect(() =>
      runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        insertReservation(db, gen, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: "First Use",
          phone: "0100",
          date: "2026-12-03",
          time: "10:00",
          createdBy: userId,
        });
        insertReservation(db, gen, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: "Second Use",
          phone: "0101",
          date: "2026-12-03",
          time: "10:30",
          createdBy: userId,
        });
      }),
    ).toThrow(/already been used/i);

    // Passing a generated object from a previous transaction into a new transaction fails
    const escapedRef = runImmediateTransaction(db, () =>
      generateReservationReference(db, { branchId: br1Id, now: fixedNow }),
    );
    expect(escapedRef.reference).toBe("BR1-2026-0001");
    expect(() =>
      runImmediateTransaction(db, () =>
        insertReservation(db, escapedRef, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: "Stale Tx",
          phone: "0100",
          date: "2026-12-03",
          time: "11:00",
          createdBy: userId,
        }),
      ),
    ).toThrow(/does not belong to the active transaction/i);

    // Every failed insertReservation transaction rolled back; only the committed escapedRef incremented 0001
    const ok = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Clean Patient",
        phone: "01000000500",
        date: "2026-12-03",
        time: "10:00",
        createdBy: userId,
      });
    });
    expect(ok.reference).toBe("BR1-2026-0002");
  });

  it("rolls back counter on failed insert and double-booking errors so there are never gaps", () => {
    const { db, br1Id, docBr1Id, docBr2Id, userId } = setupMigratedFixture();
    const fixedNow = () => new Date("2026-12-03T10:00:00Z");

    // 1. First successful booking -> BR1-2026-0001
    const first = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Booked One",
        phone: "01000000001",
        date: "2026-12-03",
        time: "14:00",
        createdBy: userId,
      });
    });
    expect(first.reference).toBe("BR1-2026-0001");

    // 2. Double booking on same doctor/date/time surfaces DB UNIQUE error and rolls back 0002
    expect(() =>
      runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        expect(gen.number).toBe(2);
        return insertReservation(db, gen, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: "Double Booked",
          phone: "01000000002",
          date: "2026-12-03",
          time: "14:00",
          createdBy: userId,
        });
      }),
    ).toThrow(/UNIQUE constraint failed/i);

    // 3. Branch/doctor mismatch FK failure rolls back 0002
    expect(() =>
      runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        return insertReservation(db, gen, {
          branchId: br1Id,
          doctorId: docBr2Id, // belongs to br2, not br1
          patientName: "Wrong Doctor Branch",
          phone: "01000000003",
          date: "2026-12-03",
          time: "14:30",
          createdBy: userId,
        });
      }),
    ).toThrow(/FOREIGN KEY constraint failed/i);

    // 4. Invalid time CHECK constraint failure rolls back 0002
    expect(() =>
      runImmediateTransaction(db, () => {
        const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        return insertReservation(db, gen, {
          branchId: br1Id,
          doctorId: docBr1Id,
          patientName: "Bad Time",
          phone: "01000000004",
          date: "2026-12-03",
          time: "25:00",
          createdBy: userId,
        });
      }),
    ).toThrow(/CHECK constraint failed/i);

    // 5. Explicit error thrown after reference generation rolls back 0002
    expect(() =>
      runImmediateTransaction(db, () => {
        generateReservationReference(db, { branchId: br1Id, now: fixedNow });
        throw new Error("Simulated post-generation failure");
      }),
    ).toThrow(/Simulated post-generation failure/);

    // Counter must still be 1
    expect(
      db
        .prepare("SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'reservation' AND year = 2026")
        .get(br1Id),
    ).toEqual({ last_number: 1 });

    // Next valid booking gets BR1-2026-0002 with zero gap
    const second = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, { branchId: br1Id, now: fixedNow });
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Booked Two",
        phone: "01000000005",
        date: "2026-12-03",
        time: "15:00",
        createdBy: userId,
      });
    });
    expect(second.reference).toBe("BR1-2026-0002");
  });

  it("handles many simultaneous requests across multiple SQLite connections with zero duplicates and zero gaps", async () => {
    const fixture = setupMigratedFixture();
    fixture.db.close(); // Workers open their own WAL connections to fixture.dbPath

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const connectionUrl = pathToFileURL(path.join(currentDir, "connection.ts")).href;
    const transactionsUrl = pathToFileURL(path.join(currentDir, "transactions.ts")).href;
    const reservationsUrl = pathToFileURL(path.join(currentDir, "reservations.ts")).href;

    const workerScript = `
      import { parentPort, workerData } from "node:worker_threads";
      const { openDatabase } = await import(workerData.connectionUrl);
      const { runImmediateTransaction } = await import(workerData.transactionsUrl);
      const { generateReservationReference, insertReservation } = await import(workerData.reservationsUrl);

      const signal = new Int32Array(workerData.barrierBuffer);
      const db = openDatabase(workerData.dbPath);

      try {
        // Synchronize all worker threads so they hit the database simultaneously
        if (Atomics.add(signal, 0, 1) + 1 === workerData.workerCount) {
          Atomics.store(signal, 1, 1);
          Atomics.notify(signal, 1);
        } else {
          while (Atomics.load(signal, 1) === 0) {
            Atomics.wait(signal, 1, 0, 50);
          }
        }
        if (Atomics.load(signal, 1) > 0) {
          const results = [];
          for (const task of workerData.tasks) {
            try {
              const res = runImmediateTransaction(db, () => {
                const gen = generateReservationReference(db, {
                  branchId: task.branchId,
                  now: () => new Date(task.nowIso),
                });
                return insertReservation(db, gen, {
                  branchId: task.branchId,
                  doctorId: task.doctorId,
                  patientName: task.patientName,
                  phone: task.phone,
                  date: task.date,
                  time: task.time,
                  createdBy: workerData.userId,
                });
              });
              results.push({ ok: true, reference: res.reference, branchId: task.branchId });
            } catch (err) {
              results.push({
                ok: false,
                branchId: task.branchId,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          }

          parentPort.postMessage(results);
        }
      } finally {
        db.close();
      }
    `;

    async function runWorkers(
      workerTasksList: Array<
        Array<{
          branchId: number;
          doctorId: number;
          patientName: string;
          phone: string;
          date: string;
          time: string;
          nowIso: string;
        }>
      >,
    ) {
      const barrierBuffer = new SharedArrayBuffer(8);
      const signal = new Int32Array(barrierBuffer);
      const workerCount = workerTasksList.length;
      const spawnedWorkers: Worker[] = [];

      try {
        return await Promise.all(
          workerTasksList.map(
            (tasks) =>
              new Promise<
                Array<{ ok: boolean; reference?: string; branchId: number; message?: string }>
              >((resolve, reject) => {
                const worker = new Worker(workerScript, {
                  eval: true,
                  execArgv: ["--import", "tsx"],
                  workerData: {
                    dbPath: fixture.dbPath,
                    connectionUrl,
                    transactionsUrl,
                    reservationsUrl,
                    barrierBuffer,
                    workerCount,
                    userId: fixture.userId,
                    tasks,
                  },
                });
                spawnedWorkers.push(worker);
                activeWorkers.add(worker);
                let payload:
                  | Array<{ ok: boolean; reference?: string; branchId: number; message?: string }>
                  | undefined;
                let settled = false;
                const abortBarrier = () => {
                  Atomics.store(signal, 1, -1);
                  Atomics.notify(signal, 1);
                };
                worker.on("message", (msg) => {
                  payload = msg;
                });
                worker.on("error", (err) => {
                  abortBarrier();
                  if (!settled) {
                    settled = true;
                    reject(err);
                  }
                });
                worker.on("exit", (code) => {
                  activeWorkers.delete(worker);
                  if (settled) {
                    return;
                  }
                  settled = true;
                  if (code !== 0) {
                    abortBarrier();
                    reject(new Error(`Worker exited with code ${code}`));
                    return;
                  }
                  if (payload === undefined) {
                    abortBarrier();
                    reject(new Error("Worker exited without sending results"));
                    return;
                  }
                  resolve(payload);
                });
              }),
          ),
        );
      } finally {
        Atomics.store(signal, 1, -1);
        Atomics.notify(signal, 1);
        await Promise.allSettled(
          spawnedWorkers
            .filter((worker) => activeWorkers.has(worker))
            .map((worker) => {
              activeWorkers.delete(worker);
              return worker.terminate();
            }),
        );
      }
    }

    // Phase A: 8 workers x 8 unique bookings each (64 simultaneous bookings split across BR1 & BR2)
    const workerCount = 8;
    const perWorker = 8;
    const uniqueTasks = Array.from({ length: workerCount }, (_, wIdx) =>
      Array.from({ length: perWorker }, (_, tIdx) => {
        const isBr1 = (wIdx + tIdx) % 2 === 0;
        const minuteIndex = wIdx * perWorker + tIdx;
        const hour = String(8 + Math.floor(minuteIndex / 60)).padStart(2, "0");
        const minute = String(minuteIndex % 60).padStart(2, "0");
        return {
          branchId: isBr1 ? fixture.br1Id : fixture.br2Id,
          doctorId: isBr1 ? fixture.docBr1Id : fixture.docBr2Id,
          patientName: `Concurrent Patient ${wIdx}-${tIdx}`,
          phone: `010${String(10000000 + minuteIndex)}`,
          date: "2026-12-10",
          time: `${hour}:${minute}`,
          nowIso: "2026-12-03T12:00:00Z",
        };
      }),
    );

    const uniqueOutcomes = (await runWorkers(uniqueTasks)).flat();
    expect(uniqueOutcomes.every((o) => o.ok)).toBe(true);

    const br1Refs = uniqueOutcomes
      .filter((o) => o.branchId === fixture.br1Id)
      .map((o) => o.reference!)
      .sort();
    const br2Refs = uniqueOutcomes
      .filter((o) => o.branchId === fixture.br2Id)
      .map((o) => o.reference!)
      .sort();

    expect(br1Refs).toHaveLength(32);
    expect(br2Refs).toHaveLength(32);
    expect(new Set(br1Refs).size).toBe(32);
    expect(new Set(br2Refs).size).toBe(32);
    expect(br1Refs).toEqual(
      Array.from({ length: 32 }, (_, i) => `BR1-2026-${String(i + 1).padStart(4, "0")}`),
    );
    expect(br2Refs).toEqual(
      Array.from({ length: 32 }, (_, i) => `BR2-2026-${String(i + 1).padStart(4, "0")}`),
    );

    // Phase B: Simultaneous contested slot (6 workers race for the same BR1 slot) + 4 distinct BR1 bookings
    const contestedTasks = [
      ...Array.from({ length: 6 }, (_, i) => [
        {
          branchId: fixture.br1Id,
          doctorId: fixture.docBr1Id,
          patientName: `Racer ${i}`,
          phone: `0110000000${i}`,
          date: "2026-12-11",
          time: "15:00", // same slot -> only 1 can succeed, 5 must roll back
          nowIso: "2026-12-03T12:05:00Z",
        },
      ]),
      ...Array.from({ length: 4 }, (_, i) => [
        {
          branchId: fixture.br1Id,
          doctorId: fixture.docBr1Id,
          patientName: `Distinct ${i}`,
          phone: `0120000000${i}`,
          date: "2026-12-11",
          time: `16:0${i}`,
          nowIso: "2026-12-03T12:05:00Z",
        },
      ]),
    ];

    const contestedOutcomes = (await runWorkers(contestedTasks)).flat();
    const successes = contestedOutcomes.filter((o) => o.ok);
    const failures = contestedOutcomes.filter((o) => !o.ok);

    expect(successes).toHaveLength(5); // 1 winner on 15:00 + 4 distinct 16:0x
    expect(failures).toHaveLength(5);
    for (const f of failures) {
      expect(f.message).toMatch(/UNIQUE constraint failed/i);
    }

    // Verify all persisted BR1 rows form an exact gap-free sequence 0001..0037
    const verifyDb = openDatabase(fixture.dbPath);
    openDbs.push(verifyDb);
    const allBr1Rows = verifyDb
      .prepare(
        "SELECT reference FROM reservations WHERE branch_id = ? ORDER BY reference ASC",
      )
      .all(fixture.br1Id) as Array<{ reference: string }>;

    expect(allBr1Rows.map((r) => r.reference)).toEqual(
      Array.from({ length: 37 }, (_, i) => `BR1-2026-${String(i + 1).padStart(4, "0")}`),
    );
    expect(
      verifyDb
        .prepare("SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'reservation' AND year = 2026")
        .get(fixture.br1Id),
    ).toEqual({ last_number: 37 });
  }, 30_000);
});
