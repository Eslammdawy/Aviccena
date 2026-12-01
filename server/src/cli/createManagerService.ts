import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import dotenv from "dotenv";
import { z } from "zod";
import { hashPassword } from "../auth/password.js";
import { generateTemporaryPassword } from "../auth/passwordPolicy.js";
import { writeAuditLog } from "../db/audit.js";
import { openDatabase } from "../db/connection.js";
import {
  assertMigrationsUpToDate,
  resolveDefaultMigrationsDir,
} from "../db/migrator.js";
import { fullNameSchema, usernameSchema } from "../schemas/auth.js";
import { formatCairoIsoTimestamp } from "../utils/time.js";

const cliEnvSchema = z.object({
  DATABASE_PATH: z.string().trim().min(1).default("./data/avicenna.sqlite"),
});

export interface CreateManagerInput {
  username: string;
  fullName: string;
}

export interface CreateManagerOptions {
  now?: () => Date;
  signal?: AbortSignal;
  hashPasswordFn?: (
    password: string,
    options?: { username?: string },
  ) => Promise<string>;
}

export interface CreateManagerResult {
  userId: number;
  username: string;
  fullName: string;
  temporaryPassword: string;
  createdAt: string;
}

export interface CliReadableStream extends NodeJS.ReadableStream {
  isTTY?: boolean;
}

export interface CliWritableStream extends NodeJS.WritableStream {
  isTTY?: boolean;
}

export interface RunCreateManagerCliOptions {
  argv?: readonly string[];
  envFilePath?: string;
  processEnv?: NodeJS.ProcessEnv;
  repoRootDir?: string;
  migrationsDir?: string;
  input?: CliReadableStream;
  output?: CliWritableStream;
  now?: () => Date;
  hashPasswordFn?: (
    password: string,
    options?: { username?: string },
  ) => Promise<string>;
}

export type RunCreateManagerCliResult =
  | { status: "created"; manager: CreateManagerResult }
  | { status: "cancelled"; reason: "declined" | "sigint" | "eof" };

export class CliCancelledError extends Error {
  readonly reason: "sigint" | "eof";

  constructor(reason: "sigint" | "eof", message = "Operation cancelled.") {
    super(message);
    this.name = "CliCancelledError";
    this.reason = reason;
  }
}

function resolveDefaultRepoRoot(): string {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  // Resolves to repo root from both src/cli and dist/cli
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
 * Resolves the configured SQLite database file path without creating any file or directory.
 */
export function resolveCliDatabasePath(options: {
  repoRootDir?: string;
  envFilePath?: string;
  processEnv?: NodeJS.ProcessEnv;
}): string {
  const repoRootDir = options.repoRootDir ?? resolveDefaultRepoRoot();
  const envFilePath = options.envFilePath ?? path.join(repoRootDir, ".env");
  const processEnv = options.processEnv ?? process.env;

  const mergedEnv = loadMergedCliEnv(envFilePath, processEnv);
  const parsed = cliEnvSchema.safeParse({
    DATABASE_PATH:
      mergedEnv.DATABASE_PATH?.trim() === "" ? undefined : mergedEnv.DATABASE_PATH,
  });

  if (!parsed.success) {
    throw new Error(
      `Invalid DATABASE_PATH configuration: ${JSON.stringify(parsed.error.flatten().fieldErrors)}`,
    );
  }

  return path.isAbsolute(parsed.data.DATABASE_PATH)
    ? parsed.data.DATABASE_PATH
    : path.resolve(repoRootDir, parsed.data.DATABASE_PATH);
}

/**
 * Creates a manager account with `must_change_password=1`, `branch_id=NULL`,
 * a random temporary password, and an atomic `audit_log` entry inside one transaction.
 * Refuses pending migrations and duplicate usernames (ignoring case).
 */
export async function createManagerInDatabase(
  db: Database.Database,
  migrationsDir: string,
  input: CreateManagerInput,
  options: CreateManagerOptions = {},
): Promise<CreateManagerResult> {
  assertMigrationsUpToDate(db, migrationsDir);

  const parsedUsername = usernameSchema.safeParse(input.username);
  if (!parsedUsername.success) {
    throw new Error(parsedUsername.error.issues[0]?.message ?? "Invalid username");
  }

  const parsedFullName = fullNameSchema.safeParse(input.fullName);
  if (!parsedFullName.success) {
    throw new Error(parsedFullName.error.issues[0]?.message ?? "Invalid full name");
  }

  const normalizedUsername = parsedUsername.data;
  const validatedFullName = parsedFullName.data;

  const selectExisting = db.prepare(
    "SELECT id FROM users WHERE username = ? COLLATE NOCASE",
  );
  if (selectExisting.get(normalizedUsername) !== undefined) {
    throw new Error(
      `A user with username "${normalizedUsername}" already exists. Existing users are never overwritten.`,
    );
  }

  const temporaryPassword = generateTemporaryPassword({
    username: normalizedUsername,
  });
  const hashFn = options.hashPasswordFn ?? hashPassword;
  const passwordHash = await hashFn(temporaryPassword, {
    username: normalizedUsername,
  });

  if (options.signal?.aborted) {
    throw new CliCancelledError("sigint");
  }

  const now = options.now ?? (() => new Date());

  const insertUserStmt = db.prepare(
    `INSERT INTO users (
       username,
       full_name,
       password_hash,
       role,
       branch_id,
       active,
       must_change_password,
       password_changed_at,
       created_at,
       updated_at
     ) VALUES (?, ?, ?, 'manager', NULL, 1, 1, NULL, ?, ?)`,
  );

  const writeInTransaction = db.transaction((): { userId: number; createdAt: string } => {
    if (selectExisting.get(normalizedUsername) !== undefined) {
      throw new Error(
        `A user with username "${normalizedUsername}" already exists. Existing users are never overwritten.`,
      );
    }

    const createdAt = formatCairoIsoTimestamp(now());
    const info = insertUserStmt.run(
      normalizedUsername,
      validatedFullName,
      passwordHash,
      createdAt,
      createdAt,
    );
    const userId = Number(info.lastInsertRowid);

    writeAuditLog(
      db,
      {
        userId: null,
        action: "user.created",
        entity: "user",
        entityId: String(userId),
        details: {
          source: "cli:create-manager",
          username: normalizedUsername,
          role: "manager",
          must_change_password: true,
        },
      },
      { timestamp: createdAt },
    );

    return { userId, createdAt };
  });

  const { userId, createdAt } = writeInTransaction.immediate();

  return {
    userId,
    username: normalizedUsername,
    fullName: validatedFullName,
    temporaryPassword,
    createdAt,
  };
}

/**
 * Interactive CLI workflow for creating an initial or additional manager account.
 */
export async function runCreateManagerCli(
  options: RunCreateManagerCliOptions = {},
): Promise<RunCreateManagerCliResult> {
  const argv = options.argv ?? process.argv.slice(2);
  if (argv.length > 0) {
    throw new Error(
      "create-manager is interactive-only and does not accept command-line arguments or passwords.",
    );
  }

  const input: CliReadableStream = options.input ?? process.stdin;
  const output: CliWritableStream = options.output ?? process.stdout;
  if (input.isTTY !== true || output.isTTY !== true) {
    throw new Error(
      "create-manager requires an interactive terminal (TTY) for input and output.",
    );
  }

  const dbPath = resolveCliDatabasePath({
    repoRootDir: options.repoRootDir,
    envFilePath: options.envFilePath,
    processEnv: options.processEnv,
  });

  if (!fs.existsSync(dbPath) || !fs.statSync(dbPath).isFile()) {
    throw new Error(
      `Database file does not exist at "${dbPath}". Run "npm run migrate" first; create-manager never creates an empty database.`,
    );
  }

  const migrationsDir = options.migrationsDir ?? resolveDefaultMigrationsDir();
  const db = openDatabase(dbPath);

  try {
    assertMigrationsUpToDate(db, migrationsDir);

    output.write(`Using database: ${dbPath}\n`);

    const rl = readline.createInterface({
      input,
      output,
      terminal: true,
    });

    const abortController = new AbortController();
    let cancelReason: "sigint" | "eof" | null = null;

    const handleSigint = (): void => {
      if (cancelReason === null) {
        cancelReason = "sigint";
        abortController.abort();
      }
      rl.close();
    };

    const handleClose = (): void => {
      if (cancelReason === null) {
        cancelReason = "eof";
        abortController.abort();
      }
    };

    rl.on("SIGINT", handleSigint);
    rl.on("close", handleClose);

    const askQuestion = async (prompt: string): Promise<string> => {
      if (abortController.signal.aborted) {
        throw new CliCancelledError(cancelReason ?? "sigint");
      }
      try {
        return await rl.question(prompt, { signal: abortController.signal });
      } catch (err) {
        if (cancelReason !== null) {
          throw new CliCancelledError(cancelReason);
        }
        if (err instanceof Error && err.name === "AbortError") {
          throw new CliCancelledError("sigint");
        }
        throw err;
      }
    };

    try {
      const rawUsername = await askQuestion("Username: ");
      const parsedUsername = usernameSchema.safeParse(rawUsername);
      if (!parsedUsername.success) {
        throw new Error(
          parsedUsername.error.issues[0]?.message ?? "Invalid username",
        );
      }
      const normalizedUsername = parsedUsername.data;

      const existing = db
        .prepare("SELECT id FROM users WHERE username = ? COLLATE NOCASE")
        .get(normalizedUsername) as { id: number } | undefined;
      if (existing !== undefined) {
        throw new Error(
          `A user with username "${normalizedUsername}" already exists. Existing users are never overwritten.`,
        );
      }

      const rawFullName = await askQuestion("Full name: ");
      const parsedFullName = fullNameSchema.safeParse(rawFullName);
      if (!parsedFullName.success) {
        throw new Error(
          parsedFullName.error.issues[0]?.message ?? "Invalid full name",
        );
      }
      const validatedFullName = parsedFullName.data;

      output.write(`Normalized username: ${normalizedUsername}\n`);
      output.write(`Full name: ${validatedFullName}\n`);

      const confirmation = (
        await askQuestion(`Create manager account "${normalizedUsername}"? (y/N): `)
      )
        .trim()
        .toLowerCase();

      if (confirmation !== "y" && confirmation !== "yes") {
        output.write("Cancelled. No changes were made.\n");
        return { status: "cancelled", reason: "declined" };
      }

      // Stop listening to close/SIGINT on readline before closing it cleanly.
      rl.off("close", handleClose);
      rl.off("SIGINT", handleSigint);
      rl.close();

      const hashAbortController = new AbortController();
      const onProcessSigint = (): void => {
        hashAbortController.abort();
      };
      process.once("SIGINT", onProcessSigint);

      try {
        const manager = await createManagerInDatabase(
          db,
          migrationsDir,
          {
            username: normalizedUsername,
            fullName: validatedFullName,
          },
          {
            now: options.now,
            signal: hashAbortController.signal,
            hashPasswordFn: options.hashPasswordFn,
          },
        );

        output.write(
          `\nManager account "${manager.username}" created (id=${manager.userId}, must_change_password=1).\n`,
        );
        output.write("Temporary password (shown once; change on first login):\n");
        output.write(`${manager.temporaryPassword}\n`);

        return { status: "created", manager };
      } finally {
        process.off("SIGINT", onProcessSigint);
      }
    } catch (err) {
      if (err instanceof CliCancelledError) {
        output.write("\nCancelled. No changes were made.\n");
        return { status: "cancelled", reason: err.reason };
      }
      throw err;
    } finally {
      rl.off("SIGINT", handleSigint);
      rl.off("close", handleClose);
      rl.close();
    }
  } finally {
    db.close();
  }
}
