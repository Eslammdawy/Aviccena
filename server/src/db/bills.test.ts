import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  generateTransactionReference,
  insertTransaction,
  voidTransaction,
  type GeneratedTransactionReference,
} from "./bills.js";
import { openDatabase } from "./connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "./migrator.js";
import { generateReservationReference, insertReservation } from "./reservations.js";
import { runImmediateTransaction } from "./transactions.js";

const T0 = "2026-11-29T10:00:00+02:00";

interface SeededFixture {
  dbPath: string;
  db: Database.Database;
  br1Id: number;
  br2Id: number;
  docBr1Id: number;
  docBr2Id: number;
  userId: number;
}

describe("transaction reference generation and DB bill insertion", () => {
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

  function setupMigratedFixture(): SeededFixture {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "avicenna-bills-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "bills.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());

    const br1Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("br1", "Downtown", T0, T0).lastInsertRowid,
    );
    const br2Id = Number(
      db
        .prepare(
          "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("MAI", "Maadi", T0, T0).lastInsertRowid,
    );
    const userId = Number(
      db
        .prepare(
          `INSERT INTO users (username, full_name, password_hash, role, branch_id, created_at, updated_at)
           VALUES (?, ?, ?, 'receptionist', ?, ?, ?)`,
        )
        .run("rec_one", "Receptionist One", "hash", br1Id, T0, T0)
        .lastInsertRowid,
    );
    const docBr1Id = Number(
      db
        .prepare(
          `INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(br1Id, "Dr. Salma", "Cardiology", T0, T0).lastInsertRowid,
    );
    const docBr2Id = Number(
      db
        .prepare(
          `INSERT INTO doctors (branch_id, name, specialty, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(br2Id, "Dr. Tarek", "Dermatology", T0, T0).lastInsertRowid,
    );

    return { dbPath, db, br1Id, br2Id, docBr1Id, docBr2Id, userId };
  }

  it("generates {CODE}-INV-YYYY-NNNN references independently of reservation counters and continues past 9999", () => {
    const { db, br1Id, docBr1Id, userId } = setupMigratedFixture();
    const fixedNow = () => new Date("2026-12-03T12:00:00Z");

    // Reservation counter in same branch/year starts at 0001 independently
    const res1 = runImmediateTransaction(db, () => {
      const gen = generateReservationReference(db, {
        branchId: br1Id,
        now: fixedNow,
      });
      return insertReservation(db, gen, {
        branchId: br1Id,
        doctorId: docBr1Id,
        patientName: "Amina Hassan",
        phone: "01012345678",
        date: "2026-12-10",
        time: "10:00",
        createdBy: userId,
      });
    });
    expect(res1.reference).toBe("BR1-2026-0001");

    const bill1 = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: br1Id,
        now: fixedNow,
      });
      expect(gen.createdAt).toBe("2026-12-03T14:00:00+02:00");
      expect(gen.businessDate).toBe("2026-12-03");
      return insertTransaction(db, gen, {
        branchId: br1Id,
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
        doctorId: docBr1Id,
        reservationId: res1.id,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        platformRateBp: 0,
        paymentMethod: "cash",
        createdBy: userId,
      });
    });
    expect(bill1.reference).toBe("BR1-INV-2026-0001");

    // Advance transaction counter to 9999 and verify 10000
    db.prepare(
      `UPDATE counters SET last_number = 9999
       WHERE branch_id = ? AND entity = 'transaction' AND year = 2026`,
    ).run(br1Id);

    const bill10000 = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: br1Id,
        now: fixedNow,
      });
      return insertTransaction(db, gen, {
        branchId: br1Id,
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
        doctorId: docBr1Id,
        amount: 301,
        patientSource: "vezeeta",
        clinicRateBp: 2500,
        platformRateBp: 1500,
        paymentMethod: "card",
        createdBy: userId,
      });
    });
    expect(bill10000.reference).toBe("BR1-INV-2026-10000");

    const row = db
      .prepare(
        `SELECT reference, business_date, created_at, clinic_amount, platform_amount, doctor_amount, doctor_rate_bp
         FROM transactions WHERE id = ?`,
      )
      .get(bill10000.id) as {
      reference: string;
      business_date: string;
      created_at: string;
      clinic_amount: number;
      platform_amount: number;
      doctor_amount: number;
      doctor_rate_bp: number;
    };
    expect(row).toEqual({
      reference: "BR1-INV-2026-10000",
      business_date: "2026-12-03",
      created_at: "2026-12-03T14:00:00+02:00",
      clinic_amount: 75,
      platform_amount: 45,
      doctor_amount: 181,
      doctor_rate_bp: 6000,
    });
  });

  it("uses Africa/Cairo year around midnight on 31 December for reference, business_date, and created_at", () => {
    const { db, br1Id, docBr1Id, userId } = setupMigratedFixture();

    // 2026-12-31T21:59:59Z === 2026-12-31T23:59:59+02:00 (Cairo 2026)
    const bill2026 = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: br1Id,
        now: () => new Date("2026-12-31T21:59:59Z"),
      });
      return insertTransaction(db, gen, {
        branchId: br1Id,
        idempotencyKey: "33333333-3333-4333-8333-333333333333",
        doctorId: docBr1Id,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 2000,
        platformRateBp: 0,
        paymentMethod: "cash",
        createdBy: userId,
      });
    });
    expect(bill2026.reference).toBe("BR1-INV-2026-0001");

    // 1 second later: 2026-12-31T22:00:00Z === 2027-01-01T00:00:00+02:00 (Cairo 2027)
    const bill2027 = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: br1Id,
        now: () => new Date("2026-12-31T22:00:00Z"),
      });
      return insertTransaction(db, gen, {
        branchId: br1Id,
        idempotencyKey: "44444444-4444-4444-8444-444444444444",
        doctorId: docBr1Id,
        amount: 200,
        patientSource: "clinic",
        clinicRateBp: 2000,
        platformRateBp: 0,
        paymentMethod: "cash",
        createdBy: userId,
      });
    });
    expect(bill2027.reference).toBe("BR1-INV-2027-0001");

    const rows = db
      .prepare(
        "SELECT reference, business_date, created_at FROM transactions ORDER BY id ASC",
      )
      .all() as Array<{
      reference: string;
      business_date: string;
      created_at: string;
    }>;
    expect(rows).toEqual([
      {
        reference: "BR1-INV-2026-0001",
        business_date: "2026-12-31",
        created_at: "2026-12-31T23:59:59+02:00",
      },
      {
        reference: "BR1-INV-2027-0001",
        business_date: "2027-01-01",
        created_at: "2027-01-01T00:00:00+02:00",
      },
    ]);
  });

  it("rolls back counter on failed insert so there are zero gaps and enforces single-use/tx/branch guards", () => {
    const { db, br1Id, br2Id, docBr1Id, docBr2Id, userId } =
      setupMigratedFixture();
    const fixedNow = () => new Date("2026-12-03T12:00:00Z");

    expect(() =>
      generateTransactionReference(db, { branchId: br1Id, now: fixedNow }),
    ).toThrow(/runImmediateTransaction/);

    // Failed insert (cross-branch doctor FK failure) must roll back counter
    expect(() =>
      runImmediateTransaction(db, () => {
        const gen = generateTransactionReference(db, {
          branchId: br1Id,
          now: fixedNow,
        });
        insertTransaction(db, gen, {
          branchId: br1Id,
          idempotencyKey: "55555555-5555-4555-8555-555555555555",
          doctorId: docBr2Id,
          amount: 100,
          patientSource: "clinic",
          clinicRateBp: 3000,
          platformRateBp: 0,
          paymentMethod: "cash",
          createdBy: userId,
        });
      }),
    ).toThrow();

    expect(
      db
        .prepare(
          "SELECT last_number FROM counters WHERE branch_id = ? AND entity = 'transaction'",
        )
        .get(br1Id),
    ).toBeUndefined();

    // Cross-transaction generated ref rejected
    let leakedRef: GeneratedTransactionReference | undefined;
    expect(() =>
      runImmediateTransaction(db, () => {
        leakedRef = generateTransactionReference(db, {
          branchId: br1Id,
          now: fixedNow,
        });
        throw new Error("abort");
      }),
    ).toThrow("abort");

    expect(() =>
      runImmediateTransaction(db, () => {
        insertTransaction(db, leakedRef!, {
          branchId: br1Id,
          idempotencyKey: "66666666-6666-4666-8666-666666666666",
          doctorId: docBr1Id,
          amount: 100,
          patientSource: "clinic",
          clinicRateBp: 3000,
          platformRateBp: 0,
          paymentMethod: "cash",
          createdBy: userId,
        });
      }),
    ).toThrow(/active transaction/i);

    // Cross-branch ref rejected and counter rolled back
    expect(() =>
      runImmediateTransaction(db, () => {
        const genBr1 = generateTransactionReference(db, {
          branchId: br1Id,
          now: fixedNow,
        });
        insertTransaction(db, genBr1, {
          branchId: br2Id,
          idempotencyKey: "77777777-7777-4777-8777-777777777777",
          doctorId: docBr2Id,
          amount: 100,
          patientSource: "clinic",
          clinicRateBp: 3000,
          platformRateBp: 0,
          paymentMethod: "cash",
          createdBy: userId,
        });
      }),
    ).toThrow(/branchId does not match/i);

    // Next valid insert still gets 0001
    const first = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: br1Id,
        now: fixedNow,
      });
      return insertTransaction(db, gen, {
        branchId: br1Id,
        idempotencyKey: "88888888-8888-4888-8888-888888888888",
        doctorId: docBr1Id,
        amount: 100,
        patientSource: "clinic",
        clinicRateBp: 3000,
        platformRateBp: 0,
        paymentMethod: "cash",
        createdBy: userId,
      });
    });
    expect(first.reference).toBe("BR1-INV-2026-0001");
  });

  it("handles many simultaneous bills across multiple SQLite connections with unique consecutive references", async () => {
    const fixture = setupMigratedFixture();
    fixture.db.close();

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const connectionUrl = pathToFileURL(
      path.join(currentDir, "connection.ts"),
    ).href;
    const transactionsUrl = pathToFileURL(
      path.join(currentDir, "transactions.ts"),
    ).href;
    const billsUrl = pathToFileURL(path.join(currentDir, "bills.ts")).href;

    const workerScript = `
      import { parentPort, workerData } from "node:worker_threads";
      const { openDatabase } = await import(workerData.connectionUrl);
      const { runImmediateTransaction } = await import(workerData.transactionsUrl);
      const { generateTransactionReference, insertTransaction } = await import(workerData.billsUrl);

      const signal = new Int32Array(workerData.barrierBuffer);
      const db = openDatabase(workerData.dbPath);

      try {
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
            const res = runImmediateTransaction(db, () => {
              const gen = generateTransactionReference(db, {
                branchId: task.branchId,
                now: () => new Date(task.nowIso),
              });
              return insertTransaction(db, gen, {
                branchId: task.branchId,
                idempotencyKey: task.idempotencyKey,
                doctorId: task.doctorId,
                amount: task.amount,
                patientSource: "clinic",
                clinicRateBp: 3000,
                platformRateBp: 0,
                paymentMethod: "cash",
                createdBy: workerData.userId,
              });
            });
            results.push({ reference: res.reference, branchId: task.branchId });
          }

          parentPort.postMessage(results);
        }
      } finally {
        db.close();
      }
    `;

    const workerCount = 8;
    const perWorker = 8;
    const barrierBuffer = new SharedArrayBuffer(8);

    const workerTasksList = Array.from({ length: workerCount }, (_, wIdx) =>
      Array.from({ length: perWorker }, (_, tIdx) => {
        const isBr1 = (wIdx + tIdx) % 2 === 0;
        const seq = wIdx * perWorker + tIdx + 1;
        return {
          branchId: isBr1 ? fixture.br1Id : fixture.br2Id,
          doctorId: isBr1 ? fixture.docBr1Id : fixture.docBr2Id,
          amount: 100 + seq,
          idempotencyKey: `aaaaaaaa-bbbb-4ccc-8ddd-${String(seq).padStart(12, "0")}`,
          nowIso: "2026-12-03T12:00:00Z",
        };
      }),
    );

    const signal = new Int32Array(barrierBuffer);
    const spawnedWorkers: Worker[] = [];
    let outcomes: Array<{ reference: string; branchId: number }>;
    try {
      outcomes = (
        await Promise.all(
          workerTasksList.map(
            (tasks) =>
              new Promise<Array<{ reference: string; branchId: number }>>(
                (resolve, reject) => {
                  const worker = new Worker(workerScript, {
                    eval: true,
                    execArgv: ["--import", "tsx"],
                    workerData: {
                      dbPath: fixture.dbPath,
                      connectionUrl,
                      transactionsUrl,
                      billsUrl,
                      barrierBuffer,
                      workerCount,
                      userId: fixture.userId,
                      tasks,
                    },
                  });
                  spawnedWorkers.push(worker);
                  activeWorkers.add(worker);
                  let message:
                    | Array<{ reference: string; branchId: number }>
                    | undefined;
                  let settled = false;
                  const abortBarrier = () => {
                    Atomics.store(signal, 1, -1);
                    Atomics.notify(signal, 1);
                  };
                  worker.on("message", (msg) => {
                    message = msg;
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
                    if (message === undefined) {
                      abortBarrier();
                      reject(new Error("Worker exited without sending results"));
                      return;
                    }
                    resolve(message);
                  });
                },
              ),
          ),
        )
      ).flat();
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

    const br1Refs = outcomes
      .filter((o) => o.branchId === fixture.br1Id)
      .map((o) => o.reference)
      .sort();
    const br2Refs = outcomes
      .filter((o) => o.branchId === fixture.br2Id)
      .map((o) => o.reference)
      .sort();

    expect(br1Refs).toEqual(
      Array.from(
        { length: 32 },
        (_, i) => `BR1-INV-2026-${String(i + 1).padStart(4, "0")}`,
      ),
    );
    expect(br2Refs).toEqual(
      Array.from(
        { length: 32 },
        (_, i) => `MAI-INV-2026-${String(i + 1).padStart(4, "0")}`,
      ),
    );
  }, 30_000);

  it("voids a transaction inside runImmediateTransaction, preserves financial fields, and lets triggers reject re-voids and earlier timestamps", () => {
    const { db, br1Id, docBr1Id, userId } = setupMigratedFixture();
    const createdNow = new Date("2026-12-03T12:00:00Z");

    const inserted = runImmediateTransaction(db, () => {
      const gen = generateTransactionReference(db, {
        branchId: br1Id,
        now: () => createdNow,
      });
      return insertTransaction(db, gen, {
        branchId: br1Id,
        idempotencyKey: "550e8400-e29b-41d4-a716-446655440099",
        doctorId: docBr1Id,
        amount: 500,
        patientSource: "clinic",
        clinicRateBp: 3000,
        platformRateBp: 0,
        paymentMethod: "cash",
        createdBy: userId,
      });
    });

    // Must be called inside runImmediateTransaction
    expect(() =>
      voidTransaction(db, {
        id: inserted.id,
        branchId: br1Id,
        voidedAt: "2026-12-03T14:05:00+02:00",
        voidedBy: userId,
        voidReason: "Mistake in billing",
      }),
    ).toThrow(/runImmediateTransaction/);

    // Earlier voided_at hits trigger
    expect(() =>
      runImmediateTransaction(db, () => {
        voidTransaction(db, {
          id: inserted.id,
          branchId: br1Id,
          voidedAt: "2026-12-03T13:59:59+02:00",
          voidedBy: userId,
          voidReason: "Earlier clock",
        });
      }),
    ).toThrow(/Transaction voided_at cannot be earlier than created_at/);

    // Successful void
    runImmediateTransaction(db, () => {
      voidTransaction(db, {
        id: inserted.id,
        branchId: br1Id,
        voidedAt: "2026-12-03T14:05:00+02:00",
        voidedBy: userId,
        voidReason: "Wrong amount entered",
      });
    });

    const row = db
      .prepare(
        `SELECT amount, clinic_amount, doctor_amount, voided_at, voided_by, void_reason
         FROM transactions
         WHERE id = ?`,
      )
      .get(inserted.id) as {
      amount: number;
      clinic_amount: number;
      doctor_amount: number;
      voided_at: string;
      voided_by: number;
      void_reason: string;
    };
    expect(row).toEqual({
      amount: 500,
      clinic_amount: 150,
      doctor_amount: 350,
      voided_at: "2026-12-03T14:05:00+02:00",
      voided_by: userId,
      void_reason: "Wrong amount entered",
    });

    // Second void hits trigger
    expect(() =>
      runImmediateTransaction(db, () => {
        voidTransaction(db, {
          id: inserted.id,
          branchId: br1Id,
          voidedAt: "2026-12-03T14:06:00+02:00",
          voidedBy: userId,
          voidReason: "Second attempt",
        });
      }),
    ).toThrow(/Voided transactions cannot be modified/);
  });
});
