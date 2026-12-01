import { runCreateManagerCli } from "./createManagerService.js";

try {
  const result = await runCreateManagerCli();
  if (result.status === "cancelled" && result.reason === "sigint") {
    process.exitCode = 130;
  }
} catch (err) {
  console.error(
    "Create manager failed:",
    err instanceof Error ? err.message : String(err),
  );
  process.exitCode = 1;
}
