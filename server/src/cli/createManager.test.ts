import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import type Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { verifyPassword } from "../auth/password.js";
import { writeAuditLog } from "../db/audit.js";
import { openDatabase } from "../db/connection.js";
import { resolveDefaultMigrationsDir, runMigrations } from "../db/migrator.js";
import { cairoIsoTimestampSchema } from "../schemas/domain.js";
import {
  createManagerInDatabase,
  runCreateManagerCli,
} from "./createManagerService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, "../..");
const repoRoot = path.resolve(serverRoot, "..");

interface UserRow {
  id: number;
  username: string;
  full_name: string;
  password_hash: string;
  role: string;
  branch_id: number | null;
  active: number;
  must_change_password: number;
  password_changed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AuditLogRow {
  id: number;
  user_id: number | null;
  action: string;
  entity: string;
  entity_id: string | null;
  details: string | null;
  created_at: string;
}

class MockTtyInput extends PassThrough {
  isTTY = true;
}

class MockTtyOutput extends PassThrough {
  isTTY = true;
  private chunks: string[] = [];
  private waiters: Array<{ substring: string; resolve: () => void }> = [];

  override write(
    chunk: string | Uint8Array,
    encoding?: BufferEncoding | ((error?: Error | null) => void),
    cb?: (error?: Error | null) => void,
  ): boolean {
    const text =
      typeof chunk === "string"
        ? chunk
        : Buffer.from(chunk).toString(
            typeof encoding === "string" ? encoding : "utf8",
          );
    this.chunks.push(text);
    const fullText = this.getText();
    this.waiters = this.waiters.filter((waiter) => {
      if (fullText.includes(waiter.substring)) {
        waiter.resolve();
        return false;
      }
      return true;
    });
    return super.write(chunk, encoding as BufferEncoding, cb);
  }

  getText(): string {
    return this.chunks.join("");
  }

  waitForText(substring: string): Promise<void> {
    if (this.getText().includes(substring)) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiters.push({ substring, resolve });
    });
  }
}

describe("create-manager CLI and audit writer", () => {
  const tempDirs: string[] = [];
  const openDbs: Database.Database[] = [];

  afterEach(() => {
    for (const db of openDbs.splice(0)) {
      if (db.open) {
        db.close();
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(prefix = "avicenna-mgr-"): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function setupMigratedDbFile(): { dir: string; dbPath: string; db: Database.Database } {
    const dir = makeTempDir();
    const dbPath = path.join(dir, "avicenna.sqlite");
    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db, resolveDefaultMigrationsDir());
    return { dir, dbPath, db };
  }

  it("creates a manager with must_change_password=1, branch_id=NULL, real scrypt hash, and atomic audit_log entry", async () => {
    const { db } = setupMigratedDbFile();
    const migrationsDir = resolveDefaultMigrationsDir();
    const fixedTime = new Date("2026-12-01T15:00:00Z");

    const created = await createManagerInDatabase(
      db,
      migrationsDir,
      {
        username: "  Manager.One  ",
        fullName: "  د. أحمد علي  ",
      },
      { now: () => fixedTime },
    );

    expect(created.username).toBe("manager.one");
    expect(created.fullName).toBe("د. أحمد علي");
    expect(created.temporaryPassword).toMatch(
      /^[2-9A-HJ-NP-Za-km-z]{4}(?:-[2-9A-HJ-NP-Za-km-z]{4}){3}$/,
    );
    expect(cairoIsoTimestampSchema.safeParse(created.createdAt).success).toBe(true);

    const user = db
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(created.userId) as UserRow | undefined;
    expect(user).toBeDefined();
    expect(user?.username).toBe("manager.one");
    expect(user?.full_name).toBe("د. أحمد علي");
    expect(user?.role).toBe("manager");
    expect(user?.branch_id).toBeNull();
    expect(user?.active).toBe(1);
    expect(user?.must_change_password).toBe(1);
    expect(user?.password_changed_at).toBeNull();
    expect(user?.created_at).toBe(created.createdAt);
    expect(user?.updated_at).toBe(created.createdAt);
    expect(user?.password_hash).toMatch(/^\$scrypt\$n=131072,r=8,p=1\$/);
    expect(
      await verifyPassword(created.temporaryPassword, user?.password_hash ?? ""),
    ).toBe(true);

    // Managers require no user_branches rows
    const userBranchesCount = db
      .prepare("SELECT COUNT(*) AS count FROM user_branches WHERE user_id = ?")
      .get(created.userId) as { count: number };
    expect(userBranchesCount.count).toBe(0);

    // Verify exact audit_log row & allow-listed details keys
    const auditRows = db
      .prepare("SELECT * FROM audit_log ORDER BY id ASC")
      .all() as AuditLogRow[];
    expect(auditRows).toHaveLength(1);
    const audit = auditRows[0]!;
    expect(audit.user_id).toBeNull();
    expect(audit.action).toBe("user.created");
    expect(audit.entity).toBe("user");
    expect(audit.entity_id).toBe(String(created.userId));
    expect(audit.created_at).toBe(created.createdAt);

    const details = JSON.parse(audit.details ?? "{}") as Record<string, unknown>;
    expect(Object.keys(details).sort()).toEqual([
      "must_change_password",
      "role",
      "source",
      "username",
    ]);
    expect(details).toEqual({
      source: "cli:create-manager",
      username: "manager.one",
      role: "manager",
      must_change_password: true,
    });
  }, 20_000);

  it("rejects duplicate usernames ignoring case without modifying existing user or writing audit rows", async () => {
    const { db } = setupMigratedDbFile();
    const migrationsDir = resolveDefaultMigrationsDir();

    const first = await createManagerInDatabase(
      db,
      migrationsDir,
      { username: "admin.one", fullName: "Admin One" },
      { hashPasswordFn: async () => "stub-hash-1" },
    );

    await expect(
      createManagerInDatabase(
        db,
        migrationsDir,
        { username: "ADMIN.ONE", fullName: "Other Admin" },
        { hashPasswordFn: async () => "stub-hash-2" },
      ),
    ).rejects.toThrow(/already exists/i);

    const users = db.prepare("SELECT * FROM users").all() as UserRow[];
    expect(users).toHaveLength(1);
    expect(users[0]?.id).toBe(first.userId);
    expect(users[0]?.full_name).toBe("Admin One");
    expect(users[0]?.password_hash).toBe("stub-hash-1");

    const auditCount = db
      .prepare("SELECT COUNT(*) AS count FROM audit_log")
      .get() as { count: number };
    expect(auditCount.count).toBe(1);
  });

  it("enforces strict allow-listed details in writeAuditLog", () => {
    const { db } = setupMigratedDbFile();

    expect(() =>
      writeAuditLog(db, {
        userId: null,
        action: "user.created",
        entity: "user",
        entityId: "1",
        details: {
          source: "cli:create-manager",
          username: "admin.one",
          role: "manager",
          must_change_password: true,
          full_name: "Should Not Be Logged",
        } as unknown as Parameters<typeof writeAuditLog<"user.created">>[1]["details"],
      }),
    ).toThrow(/Invalid audit details/);
  });

  it("refuses missing database file, pending migrations, CLI arguments, and non-TTY streams", async () => {
    const missingDir = makeTempDir();
    const missingDbPath = path.join(missingDir, "nested", "missing.sqlite");

    await expect(
      runCreateManagerCli({
        argv: ["--username", "admin"],
        input: new MockTtyInput(),
        output: new MockTtyOutput(),
      }),
    ).rejects.toThrow(/does not accept command-line arguments/i);

    await expect(
      runCreateManagerCli({
        argv: [],
        input: new PassThrough(), // not TTY
        output: new MockTtyOutput(),
      }),
    ).rejects.toThrow(/interactive terminal/i);

    await expect(
      runCreateManagerCli({
        argv: [],
        repoRootDir: missingDir,
        envFilePath: path.join(missingDir, "missing.env"),
        processEnv: { DATABASE_PATH: missingDbPath },
        input: new MockTtyInput(),
        output: new MockTtyOutput(),
      }),
    ).rejects.toThrow(/does not exist/i);
    expect(fs.existsSync(missingDbPath)).toBe(false);
    expect(fs.existsSync(path.dirname(missingDbPath))).toBe(false);

    // Pending migrations check
    const pendingDir = makeTempDir();
    const pendingDbPath = path.join(pendingDir, "unmigrated.sqlite");
    const unmigratedDb = openDatabase(pendingDbPath);
    unmigratedDb.close();

    await expect(
      runCreateManagerCli({
        argv: [],
        repoRootDir: pendingDir,
        envFilePath: path.join(pendingDir, "missing.env"),
        processEnv: { DATABASE_PATH: pendingDbPath },
        input: new MockTtyInput(),
        output: new MockTtyOutput(),
      }),
    ).rejects.toThrow(/pending migration/i);
  });

  it("runs interactive flow, shows DB path and normalized username, prints temp password once after commit, and handles decline and Ctrl+C cleanly", async () => {
    const { dir, dbPath, db } = setupMigratedDbFile();
    db.close();

    // 1. User declines confirmation ('n') -> zero rows written
    const declineInput = new MockTtyInput();
    const declineOutput = new MockTtyOutput();
    const declinePromise = runCreateManagerCli({
      argv: [],
      repoRootDir: dir,
      envFilePath: path.join(dir, "missing.env"),
      processEnv: { DATABASE_PATH: dbPath },
      input: declineInput,
      output: declineOutput,
      hashPasswordFn: async () => "stub-hash",
    });

    await declineOutput.waitForText("Username: ");
    declineInput.write("Manager.Decline\n");
    await declineOutput.waitForText("Full name: ");
    declineInput.write("Declined User\n");
    await declineOutput.waitForText("(y/N): ");
    declineInput.write("n\n");
    const declineRes = await declinePromise;
    expect(declineRes).toEqual({ status: "cancelled", reason: "declined" });
    expect(declineOutput.getText()).toContain(`Using database: ${dbPath}`);
    expect(declineOutput.getText()).toContain("Normalized username: manager.decline");

    // 2. Ctrl+C (SIGINT / \u0003) mid-prompt -> zero rows written
    const sigintInput = new MockTtyInput();
    const sigintOutput = new MockTtyOutput();
    const sigintPromise = runCreateManagerCli({
      argv: [],
      repoRootDir: dir,
      envFilePath: path.join(dir, "missing.env"),
      processEnv: { DATABASE_PATH: dbPath },
      input: sigintInput,
      output: sigintOutput,
      hashPasswordFn: async () => "stub-hash",
    });

    await sigintOutput.waitForText("Username: ");
    sigintInput.write("Manager.Cancel\n");
    await sigintOutput.waitForText("Full name: ");
    sigintInput.write("\u0003");
    const sigintRes = await sigintPromise;
    expect(sigintRes).toEqual({ status: "cancelled", reason: "sigint" });

    // 3. Confirmed creation ('y') -> creates user + audit row and prints password once on its own line
    const createInput = new MockTtyInput();
    const createOutput = new MockTtyOutput();
    const createPromise = runCreateManagerCli({
      argv: [],
      repoRootDir: dir,
      envFilePath: path.join(dir, "missing.env"),
      processEnv: { DATABASE_PATH: dbPath },
      input: createInput,
      output: createOutput,
      hashPasswordFn: async () => "stub-hash-confirmed",
    });

    await createOutput.waitForText("Username: ");
    createInput.write("  Dr.Manager_One \n");
    await createOutput.waitForText("Full name: ");
    createInput.write("  Dr. Sarah Ali  \n");
    await createOutput.waitForText("(y/N): ");
    createInput.write("y\n");
    const createRes = await createPromise;
    expect(createRes.status).toBe("created");
    if (createRes.status === "created") {
      const outText = createOutput.getText();
      expect(outText).toContain(`Using database: ${dbPath}`);
      expect(outText).toContain("Normalized username: dr.manager_one");
      const lines = outText.split(/\r?\n/);
      const passwordOccurrences = lines.filter(
        (line) => line === createRes.manager.temporaryPassword,
      );
      expect(passwordOccurrences).toHaveLength(1);
    }

    const verifyDb = openDatabase(dbPath);
    openDbs.push(verifyDb);
    const allUsers = verifyDb.prepare("SELECT * FROM users").all() as UserRow[];
    expect(allUsers).toHaveLength(1);
    expect(allUsers[0]?.username).toBe("dr.manager_one");
    expect(allUsers[0]?.full_name).toBe("Dr. Sarah Ali");
    expect(allUsers[0]?.must_change_password).toBe(1);
    expect(allUsers[0]?.branch_id).toBeNull();

    const allAudits = verifyDb.prepare("SELECT * FROM audit_log").all() as AuditLogRow[];
    expect(allAudits).toHaveLength(1);
    expect(allAudits[0]?.action).toBe("user.created");
  });

  it("refuses non-TTY execution via both tsx source and compiled dist CLI entrypoints and exposes npm scripts", () => {
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    const serverPkg = JSON.parse(
      fs.readFileSync(path.join(serverRoot, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };

    expect(serverPkg.scripts["create-manager"]).toBe("tsx src/cli/createManager.ts");
    expect(serverPkg.scripts["create-manager:prod"]).toBe(
      "node dist/cli/createManager.js",
    );
    expect(rootPkg.scripts["create-manager"]).toBe(
      "npm run create-manager --workspace=@avicenna/server",
    );
    expect(rootPkg.scripts["create-manager:prod"]).toBe(
      "npm run create-manager:prod --workspace=@avicenna/server",
    );

    const dir = makeTempDir();
    const isolatedDistDir = path.join(dir, "dist");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "create-manager-dist-test", private: true, type: "module" }),
      "utf8",
    );
    fs.symlinkSync(
      path.join(repoRoot, "node_modules"),
      path.join(dir, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const tscBin = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");
    const tscRes = spawnSync(
      process.execPath,
      [tscBin, "-p", "tsconfig.build.json", "--outDir", isolatedDistDir],
      {
        cwd: serverRoot,
        encoding: "utf8",
      },
    );
    expect(tscRes.status, tscRes.stderr).toBe(0);

    fs.cpSync(
      path.join(serverRoot, "src", "db", "migrations"),
      path.join(isolatedDistDir, "db", "migrations"),
      { recursive: true },
    );

    const dbPath = path.join(dir, "prod.sqlite");
    const db = openDatabase(dbPath);
    runMigrations(db, resolveDefaultMigrationsDir());
    db.close();

    // Test built production CLI entrypoint (non-TTY piped stdio)
    const distRes = spawnSync(
      process.execPath,
      [path.join(isolatedDistDir, "cli", "createManager.js")],
      {
        cwd: serverRoot,
        env: {
          ...process.env,
          NODE_ENV: "production",
          DATABASE_PATH: dbPath,
        },
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    expect(distRes.status).toBe(1);
    expect(distRes.stderr).toMatch(/interactive terminal/i);

    // Test built production CLI entrypoint refuses CLI arguments before TTY check
    const distArgRes = spawnSync(
      process.execPath,
      [path.join(isolatedDistDir, "cli", "createManager.js"), "--username", "admin"],
      {
        cwd: serverRoot,
        env: {
          ...process.env,
          NODE_ENV: "production",
          DATABASE_PATH: dbPath,
        },
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    expect(distArgRes.status).toBe(1);
    expect(distArgRes.stderr).toMatch(/does not accept command-line arguments/i);

    // Test tsx source CLI entrypoint (non-TTY piped stdio)
    const srcRes = spawnSync(
      process.execPath,
      ["--import", "tsx", path.join("src", "cli", "createManager.ts")],
      {
        cwd: serverRoot,
        env: {
          ...process.env,
          DATABASE_PATH: dbPath,
        },
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    expect(srcRes.status).toBe(1);
    expect(srcRes.stderr).toMatch(/interactive terminal/i);
  }, 15_000);
});
