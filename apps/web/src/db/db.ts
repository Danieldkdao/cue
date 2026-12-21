import { serverEnv } from "@/data/env/server";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";

const desktopDb = process.env.CUE_DESKTOP_DB;
const desktopMigrations = process.env.CUE_DESKTOP_MIGRATIONS;
if (desktopDb && !desktopMigrations) {
  throw new Error("Missing Cue desktop migrations folder.");
}
if (desktopDb) mkdirSync(dirname(desktopDb), { recursive: true });

const globalForDb = globalThis as unknown as { sqlite?: Database.Database };
const sqlite =
  globalForDb.sqlite ?? new Database(desktopDb ?? serverEnv.DATABASE_URL);
if (serverEnv.NODE_ENV !== "production") globalForDb.sqlite = sqlite;

sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

export const db = drizzle(sqlite, { schema });

if (desktopDb && desktopMigrations) {
  migrate(db, { migrationsFolder: desktopMigrations });
}

sqlite.exec(`
  CREATE VIRTUAL TABLE IF NOT EXISTS snippets_fts USING fts5(
    name, use_case, body, tags, content='snippets', content_rowid='rowid'
  );
`);
