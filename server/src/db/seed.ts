import { runSeedCli } from "./seeder.js";

try {
  const result = runSeedCli();
  console.log(
    `Seed complete: branches (${result.branchesInserted} inserted, ${result.branchesSkipped} skipped), doctors (${result.doctorsInserted} inserted, ${result.doctorsSkipped} skipped).`,
  );
} catch (err) {
  console.error("Seed failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
