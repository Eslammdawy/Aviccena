import type Database from "better-sqlite3";

const activeImmediateTransactions = new WeakMap<Database.Database, symbol>();

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * Returns the opaque token for the active `runImmediateTransaction` on `db`,
 * or `undefined` if `db` is not inside a `runImmediateTransaction` call.
 */
export function getActiveImmediateTransactionToken(
  db: Database.Database,
): symbol | undefined {
  return activeImmediateTransactions.get(db);
}

/**
 * Executes `fn` synchronously inside an exclusive SQLite `BEGIN IMMEDIATE` transaction.
 * Rejects nested transactions and rejects callbacks that return a Promise/thenable.
 */
export function runImmediateTransaction<T>(
  db: Database.Database,
  fn: () => T,
): T {
  if (db.inTransaction) {
    throw new Error(
      "Nested transactions are not allowed: a transaction is already active on this database connection",
    );
  }
  if (typeof fn !== "function") {
    throw new TypeError("runImmediateTransaction callback must be a function");
  }

  const txToken = Symbol("immediate_transaction");
  let committed = false;

  db.exec("BEGIN IMMEDIATE");
  activeImmediateTransactions.set(db, txToken);

  try {
    const result = fn();
    if (isPromiseLike(result)) {
      Promise.resolve(result).catch(() => {
        // Swallow async rejection after rejecting the synchronous transaction boundary.
      });
      throw new Error(
        "runImmediateTransaction callback must be synchronous and must not return a Promise",
      );
    }

    db.exec("COMMIT");
    committed = true;
    return result;
  } catch (err) {
    if (!committed && db.inTransaction) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Connection may already have rolled back automatically (e.g. ON CONFLICT ROLLBACK).
      }
    }
    throw err;
  } finally {
    activeImmediateTransactions.delete(db);
  }
}
