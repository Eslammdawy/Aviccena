import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function copyMigrationsDir(srcDir, destDir) {
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    throw new Error(`Source migrations directory does not exist: ${srcDir}`);
  }

  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  const copied = [];
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    if (!entry.name.endsWith(".sql") && entry.name !== ".gitkeep") {
      continue;
    }
    fs.copyFileSync(path.join(srcDir, entry.name), path.join(destDir, entry.name));
    copied.push(entry.name);
  }

  return copied;
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile)) {
  const serverRoot = path.resolve(path.dirname(currentFile), "..");
  const srcDir = path.join(serverRoot, "src", "db", "migrations");
  const destDir = path.join(serverRoot, "dist", "db", "migrations");
  copyMigrationsDir(srcDir, destDir);
}
