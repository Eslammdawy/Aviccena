import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createPasswordService,
  decodeStrictBase64,
  hashPassword,
  needsRehash,
  parseScryptHash,
  SCRYPT_KEY_BYTES,
  SCRYPT_N,
  SCRYPT_P,
  SCRYPT_R,
  SCRYPT_SALT_BYTES,
  ScryptBusyError,
  verifyPassword,
} from "./password.js";

describe("scrypt password hashing and verification", () => {
  it("hashes and verifies passwords with N=131072, r=8, p=1, random salts, and PHC format", async () => {
    const password = "كلمة-مرور-آمنة-🔑";
    const hash1 = await hashPassword(password);
    const hash2 = await hashPassword(password);

    expect(hash1).not.toBe(hash2);
    expect(hash1).toMatch(/^\$scrypt\$n=131072,r=8,p=1\$[A-Za-z0-9+/]+=*\$[A-Za-z0-9+/]+=*$/);

    const parsed = parseScryptHash(hash1);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.n).toBe(SCRYPT_N);
      expect(parsed.value.r).toBe(SCRYPT_R);
      expect(parsed.value.p).toBe(SCRYPT_P);
      expect(parsed.value.salt).toHaveLength(SCRYPT_SALT_BYTES);
      expect(parsed.value.key).toHaveLength(SCRYPT_KEY_BYTES);
    }

    expect(await verifyPassword(password, hash1)).toBe(true);
    expect(await verifyPassword(password, hash2)).toBe(true);
    expect(await verifyPassword("wrong-password-123", hash1)).toBe(false);
    expect(needsRehash(hash1)).toBe(false);
  }, 30_000);

  it("enforces policy on hashPassword but only size cap on verifyPassword", async () => {
    await expect(hashPassword("short")).rejects.toThrow(/at least 10/i);
    await expect(hashPassword("admin.user", { username: "Admin.User" })).rejects.toThrow(
      /username/i,
    );

    // Legacy/short password hash still verifies via verifyPassword (only 256-byte cap applies)
    const legacySalt = crypto.randomBytes(16);
    const legacyKey = crypto.scryptSync("short1", legacySalt, 64, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    });
    const legacyHash = `$scrypt$n=16384,r=8,p=1$${legacySalt.toString("base64")}$${legacyKey.toString("base64")}`;

    expect(await verifyPassword("short1", legacyHash)).toBe(true);
    expect(needsRehash(legacyHash)).toBe(true);

    // Oversized password (> 256 UTF-8 bytes) returns false without calling scrypt
    const scryptSpy = vi.fn();
    const service = createPasswordService({ scryptImpl: scryptSpy });
    expect(await service.verifyPassword("x".repeat(257), legacyHash)).toBe(false);
    expect(scryptSpy).not.toHaveBeenCalled();
  });

  it("rejects malformed, unsupported, non-canonical base64, and hostile hashes before scrypt and logs safely without secrets", async () => {
    const warnings: string[] = [];
    const scryptSpy = vi.fn();
    const service = createPasswordService({
      scryptImpl: scryptSpy,
      logWarning: (msg) => warnings.push(msg),
    });

    const validSalt = Buffer.alloc(16, 1).toString("base64");
    const validKey = Buffer.alloc(64, 2).toString("base64");
    const nonCanonicalSalt = `${validSalt.slice(0, -3)}B==`; // non-zero trailing padding bits for 16 bytes

    const badHashes = [
      "",
      "plain-text",
      "$argon2id$v=19$m=65536,t=3,p=1$c2FsdHNhbHRzYWx0$a2V5a2V5a2V5",
      `$scrypt$n=131072,r=8,p=1$${validSalt}`, // missing segment
      `$scrypt$n=0,r=8,p=1$${validSalt}$${validKey}`, // zero N
      `$scrypt$n=8192,r=8,p=1$${validSalt}$${validKey}`, // N below 16384
      `$scrypt$n=262144,r=8,p=1$${validSalt}$${validKey}`, // N above 131072
      `$scrypt$n=24576,r=8,p=1$${validSalt}$${validKey}`, // non-power-of-two N
      `$scrypt$n=131072,r=64,p=1$${validSalt}$${validKey}`, // hostile r
      `$scrypt$n=131072,r=8,p=16$${validSalt}$${validKey}`, // hostile p
      `$scrypt$n=131072,r=16,p=2$${validSalt}$${validKey}`, // 128*131072*16 = 256MiB > 128MiB single-lane cap
      `$scrypt$n=131072,r=8,p=2$${validSalt}$${validKey}`, // 128*131072*8*2 = 256MiB > 192MiB total cap
      `$scrypt$n=131072,r=8,p=1$AAAA$${validKey}`, // salt too short (3 bytes)
      `$scrypt$n=131072,r=8,p=1$${validSalt}$AAAA`, // key too short
      `$scrypt$n=131072,r=8,p=1$${validSalt.replace(/=+$/, "")}$${validKey}`, // unpadded base64
      `$scrypt$n=131072,r=8,p=1$${nonCanonicalSalt}$${validKey}`, // non-canonical base64 bits
    ];

    const secretPassword = "very-secret-candidate-password";
    for (const badHash of badHashes) {
      expect(await service.verifyPassword(secretPassword, badHash)).toBe(false);
      expect(needsRehash(badHash)).toBe(false);
    }

    expect(scryptSpy).not.toHaveBeenCalled();
    expect(warnings).toHaveLength(badHashes.length);
    for (const warning of warnings) {
      expect(warning).not.toContain(secretPassword);
      expect(warning).not.toContain(validSalt);
      expect(warning).not.toContain(validKey);
    }

    expect(decodeStrictBase64("AAAA")).not.toBeNull();
    expect(decodeStrictBase64("AA==")).not.toBeNull();
    expect(decodeStrictBase64("AB==")).toBeNull();
    expect(decodeStrictBase64("AA")).toBeNull();
  });

  it("detects needsRehash for non-default valid parameters", () => {
    const salt16 = Buffer.alloc(16, 3).toString("base64");
    const salt32 = Buffer.alloc(32, 4).toString("base64");
    const key64 = Buffer.alloc(64, 5).toString("base64");
    const key32 = Buffer.alloc(32, 6).toString("base64");

    expect(needsRehash(`$scrypt$n=131072,r=8,p=1$${salt16}$${key64}`)).toBe(false);
    expect(needsRehash(`$scrypt$n=65536,r=8,p=1$${salt16}$${key64}`)).toBe(true);
    expect(needsRehash(`$scrypt$n=131072,r=4,p=1$${salt16}$${key64}`)).toBe(true);
    expect(needsRehash(`$scrypt$n=131072,r=8,p=2$${salt16}$${key64}`)).toBe(false); // total mem 256MiB -> rejected
    expect(needsRehash(`$scrypt$n=32768,r=8,p=2$${salt16}$${key64}`)).toBe(true);
    expect(needsRehash(`$scrypt$n=131072,r=8,p=1$${salt32}$${key64}`)).toBe(true);
    expect(needsRehash(`$scrypt$n=131072,r=8,p=1$${salt16}$${key32}`)).toBe(true);
  });

  it("propagates unexpected scrypt runtime errors instead of returning false", async () => {
    const service = createPasswordService({
      scryptImpl: (_pw, _salt, _keylen, _opts, cb) => {
        cb(new Error("ERR_CRYPTO_SCRYPT_NOT_ENOUGH_MEMORY"), Buffer.alloc(0));
      },
    });

    const validHash = `$scrypt$n=131072,r=8,p=1$${Buffer.alloc(16, 1).toString("base64")}$${Buffer.alloc(64, 2).toString("base64")}`;
    await expect(service.verifyPassword("valid-password-10", validHash)).rejects.toThrow(
      /NOT_ENOUGH_MEMORY/,
    );
  });

  it("limits concurrent scrypt work to 2 with a bounded queue and throws ScryptBusyError on overflow", async () => {
    let active = 0;
    let maxObservedActive = 0;
    const pendingCallbacks: Array<() => void> = [];

    const service = createPasswordService({
      maxConcurrent: 2,
      maxQueueSize: 2,
      scryptImpl: (_pw, _salt, keylen, _opts, cb) => {
        active += 1;
        maxObservedActive = Math.max(maxObservedActive, active);
        pendingCallbacks.push(() => {
          active -= 1;
          cb(null, Buffer.alloc(keylen, 7));
        });
      },
    });

    const p1 = service.hashPassword("first-password-10");
    const p2 = service.hashPassword("second-password-10");
    const p3 = service.hashPassword("third-password-10");
    const p4 = service.hashPassword("fourth-password-10");

    // 2 active + 2 queued = full capacity; 5th must fail immediately as busy
    await expect(service.hashPassword("fifth-password-10")).rejects.toMatchObject({
      name: "ScryptBusyError",
      code: "SCRYPT_BUSY",
      message: expect.stringMatching(/busy/i),
    });
    await expect(
      service.verifyPassword(
        "sixth-password-10",
        `$scrypt$n=131072,r=8,p=1$${Buffer.alloc(16, 1).toString("base64")}$${Buffer.alloc(64, 2).toString("base64")}`,
      ),
    ).rejects.toBeInstanceOf(ScryptBusyError);

    expect(active).toBe(2);
    expect(maxObservedActive).toBe(2);
    expect(pendingCallbacks).toHaveLength(2);

    // Complete first two, releasing queued p3 and p4
    pendingCallbacks.shift()?.();
    pendingCallbacks.shift()?.();
    await Promise.all([p1, p2]);

    expect(pendingCallbacks).toHaveLength(2);
    expect(maxObservedActive).toBe(2);

    pendingCallbacks.shift()?.();
    pendingCallbacks.shift()?.();
    await Promise.all([p3, p4]);
    expect(active).toBe(0);
  });
});
