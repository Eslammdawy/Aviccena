import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import dotenv from "dotenv";
import { z } from "zod";
import { formatCairoIsoTimestamp } from "../utils/time.js";
import { openDatabase } from "./connection.js";
import { assertMigrationsUpToDate, resolveDefaultMigrationsDir } from "./migrator.js";

export interface SeedDoctorSpec {
  readonly name: string;
  readonly specialty: string;
}

export interface SeedBranchSpec {
  readonly code: string;
  readonly name: string;
  readonly doctors: readonly SeedDoctorSpec[];
}

export const SEED_BRANCHES: readonly SeedBranchSpec[] = [
  {
    code: "BR1",
    name: "Downtown",
    doctors: [
      { name: "Dr. Tariq Al-Farsi (Demo)", specialty: "Internal Medicine" },
      { name: "Dr. Nadia El-Masri (Demo)", specialty: "Pediatrics" },
      { name: "Dr. Samir Mansour (Demo)", specialty: "Cardiology" },
    ],
  },
  {
    code: "BR2",
    name: "Westbay",
    doctors: [
      { name: "Dr. Layla Khoury (Demo)", specialty: "Dermatology" },
      { name: "Dr. Omar Zaki (Demo)", specialty: "Orthopedics" },
      { name: "Dr. Huda Barakat (Demo)", specialty: "Ophthalmology" },
    ],
  },
  {
    code: "BR3",
    name: "Southside",
    doctors: [
      { name: "Dr. Rami Haddad (Demo)", specialty: "ENT" },
      { name: "Dr. Salma Darwish (Demo)", specialty: "Neurology" },
      { name: "Dr. Youssef Nabil (Demo)", specialty: "Dentistry" },
    ],
  },
] as const;

export interface SeedOptions {
  nodeEnv?: string;
  now?: () => Date;
}

export interface SeedResult {
  branchesInserted: number;
  branchesSkipped: number;
  doctorsInserted: number;
  doctorsSkipped: number;
}

export interface RunSeedCliOptions {
  envFilePath?: string;
  processEnv?: NodeJS.ProcessEnv;
  repoRootDir?: string;
  migrationsDir?: string;
  now?: () => Date;
}

const seedCliEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test"]).default("development"),
  DATABASE_PATH: z.string().trim().min(1).default("./data/avicenna.sqlite"),
});

/**
 * Ensures database seeding is only permitted in non-production environments.
 */
export function assertSeedAllowedInEnv(nodeEnv: string | undefined): void {
  const normalized = nodeEnv?.trim().toLowerCase();
  if (normalized === "production") {
    throw new Error(
      "Refusing to run seed when NODE_ENV=production. Seeding is restricted to development and test environments.",
    );
  }
  if (normalized !== undefined && normalized !== "" && normalized !== "development" && normalized !== "test") {
    throw new Error(
      `Invalid NODE_ENV="${nodeEnv}" for seed. Expected "development" or "test".`,
    );
  }
}

/**
 * Idempotently inserts demo branches and doctors inside a single IMMEDIATE transaction.
 * Existing rows are never overwritten or updated, and no users, reservations, or transactions are created.
 */
export function seedDatabase(
  db: Database.Database,
  migrationsDir: string,
  options: SeedOptions = {},
): SeedResult {
  assertSeedAllowedInEnv(options.nodeEnv ?? process.env.NODE_ENV);
  assertMigrationsUpToDate(db, migrationsDir);

  const now = options.now ?? (() => new Date());

  const selectBranchByCode = db.prepare(
    "SELECT id FROM branches WHERE code = ? COLLATE NOCASE",
  );
  const insertBranch = db.prepare(
    "INSERT INTO branches (code, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
  );
  const selectDoctorByBranchAndName = db.prepare(
    "SELECT id FROM doctors WHERE branch_id = ? AND trim(name) = trim(?) COLLATE NOCASE",
  );
  const insertDoctor = db.prepare(
    "INSERT INTO doctors (branch_id, name, specialty, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
  );

  const runInTransaction = db.transaction((): SeedResult => {
    const timestamp = formatCairoIsoTimestamp(now());
    let branchesInserted = 0;
    let branchesSkipped = 0;
    let doctorsInserted = 0;
    let doctorsSkipped = 0;

    for (const branchSpec of SEED_BRANCHES) {
      const existingBranch = selectBranchByCode.get(branchSpec.code) as
        | { id: number }
        | undefined;

      let branchId: number;
      if (existingBranch !== undefined) {
        branchId = existingBranch.id;
        branchesSkipped += 1;
      } else {
        const info = insertBranch.run(
          branchSpec.code,
          branchSpec.name,
          timestamp,
          timestamp,
        );
        branchId = Number(info.lastInsertRowid);
        branchesInserted += 1;
      }

      for (const doctorSpec of branchSpec.doctors) {
        const existingDoctor = selectDoctorByBranchAndName.get(
          branchId,
          doctorSpec.name,
        ) as { id: number } | undefined;

        if (existingDoctor !== undefined) {
          doctorsSkipped += 1;
        } else {
          insertDoctor.run(
            branchId,
            doctorSpec.name,
            doctorSpec.specialty,
            timestamp,
            timestamp,
          );
          doctorsInserted += 1;
        }
      }
    }

    return {
      branchesInserted,
      branchesSkipped,
      doctorsInserted,
      doctorsSkipped,
    };
  });

  return runInTransaction.immediate();
}

function resolveDefaultRepoRoot(): string {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  // Resolves to repo root from both src/db and dist/db
  return path.resolve(__dirname, "../../..");
}

function loadMergedCliEnv(
  envFilePath: string,
  processEnv: NodeJS.ProcessEnv,
): Record<string, string | undefined> {
  const fileValues = fs.existsSync(envFilePath)
    ? dotenv.parse(fs.readFileSync(envFilePath, "utf8"))
    : {};

  const merged: Record<string, string | undefined> = { ...fileValues };
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged;
}

/**
 * Loads environment variables (respecting `.env` without mutating global `process.env`),
 * refuses `NODE_ENV=production` before opening or creating any SQLite file, and runs `seedDatabase`.
 */
export function runSeedCli(options: RunSeedCliOptions = {}): SeedResult {
  const repoRootDir = options.repoRootDir ?? resolveDefaultRepoRoot();
  const envFilePath = options.envFilePath ?? path.join(repoRootDir, ".env");
  const processEnv = options.processEnv ?? process.env;
  const migrationsDir = options.migrationsDir ?? resolveDefaultMigrationsDir();

  const mergedEnv = loadMergedCliEnv(envFilePath, processEnv);

  // Refuse production before validating or opening DATABASE_PATH so no file or folder is created.
  assertSeedAllowedInEnv(mergedEnv.NODE_ENV);

  const normalizedNodeEnv = mergedEnv.NODE_ENV?.trim().toLowerCase();
  const parsedEnv = seedCliEnvSchema.safeParse({
    NODE_ENV: normalizedNodeEnv === "" ? undefined : normalizedNodeEnv,
    DATABASE_PATH:
      mergedEnv.DATABASE_PATH?.trim() === "" ? undefined : mergedEnv.DATABASE_PATH,
  });

  if (!parsedEnv.success) {
    throw new Error(
      `Invalid seed environment configuration: ${JSON.stringify(parsedEnv.error.flatten().fieldErrors)}`,
    );
  }

  const resolvedDatabasePath = path.isAbsolute(parsedEnv.data.DATABASE_PATH)
    ? parsedEnv.data.DATABASE_PATH
    : path.resolve(repoRootDir, parsedEnv.data.DATABASE_PATH);

  const db = openDatabase(resolvedDatabasePath);
  try {
    return seedDatabase(db, migrationsDir, {
      nodeEnv: parsedEnv.data.NODE_ENV,
      now: options.now,
    });
  } finally {
    db.close();
  }
}
