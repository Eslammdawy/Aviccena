import express from "express";
import { env } from "./config/env.js";
import { openDatabase, verifyDatabase } from "./db/connection.js";

const db = openDatabase(env.DATABASE_PATH);
const app = express();

app.use(express.json());

app.get("/api/health", (_req, res) => {
  const isConnected = verifyDatabase(db);
  if (!isConnected) {
    res.status(503).json({ status: "error", database: "disconnected" });
    return;
  }

  res.status(200).json({ status: "ok", database: "connected" });
});

const server = app.listen(env.PORT, env.HOST, () => {
  console.log(`Server listening on http://${env.HOST}:${env.PORT}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down...`);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
