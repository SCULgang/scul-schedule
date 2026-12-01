// Real databases to test on: Postgres in-process (PGlite, reached through the same `pg` driver
// the Edge Function uses), and MySQL 5.7 when TEST_MYSQL_URL is set.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Kysely, MysqlDialect, PostgresDialect } from "kysely";
import { createPool } from "mysql2";
import mysql from "mysql2/promise";
import pg from "pg";
import type { SchedulerDB } from "../supabase/functions/_shared/scheduler/core.ts";

const sqlFile = (name: string) =>
  readFileSync(new URL(`../supabase/functions/_shared/scheduler/${name}`, import.meta.url), "utf8");

/** The part of schema.sql that also runs on MySQL. */
export const portableSchema = () => sqlFile("schema.sql").split(/^-- ─+ POSTGRES ONLY/m)[0];

export interface TestDatabase {
  db: Kysely<SchedulerDB>;
  url: string;
  /** Runs raw SQL (Postgres: as the owner). */
  exec: (sql: string) => Promise<unknown>;
  close: () => Promise<void>;
}

export async function postgres(port = 0): Promise<TestDatabase> {
  const lite = await PGlite.create();
  // Supabase's API roles, with its default of giving them every new table.
  await lite.exec(`create role anon; create role authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;`);
  // Twice, because it has to be safe to re-run.
  await lite.exec(sqlFile("schema.sql"));
  await lite.exec(sqlFile("schema.sql"));
  const listenOn = port || 20_000 + Math.floor(Math.random() * 20_000);
  const server = new PGLiteSocketServer({ db: lite, host: "127.0.0.1", port: listenOn });
  await server.start();
  const url = `postgres://postgres:postgres@127.0.0.1:${listenOn}/postgres?sslmode=disable`;
  // PGlite takes one connection at a time.
  const db = new Kysely<SchedulerDB>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 1 }) }),
  });
  return {
    db,
    url,
    exec: (sql) => lite.exec(sql),
    close: async () => {
      await db.destroy();
      await server.stop();
      await lite.close();
    },
  };
}

export const mysqlUrl = process.env.TEST_MYSQL_URL;

/** A new database on the TEST_MYSQL_URL server, dropped on close. */
export async function mysql57(): Promise<TestDatabase> {
  if (!mysqlUrl) throw new Error("TEST_MYSQL_URL is not set");
  const name = `scheduler_test_${crypto.randomUUID().slice(0, 8)}`;
  const admin = await mysql.createConnection({ uri: mysqlUrl, multipleStatements: true });
  // latin1 is MySQL 5.7's default; mysql.sql has to cope with it.
  await admin.query(`create database ${name} character set latin1; use ${name};`);
  for (let i = 0; i < 2; i++) await admin.query(portableSchema());
  await admin.query(sqlFile("mysql.sql"));
  const url = new URL(mysqlUrl);
  url.pathname = `/${name}`;
  const db = new Kysely<SchedulerDB>({
    dialect: new MysqlDialect({ pool: createPool({ uri: url.href, connectionLimit: 5 }) }),
  });
  return {
    db,
    url: url.href,
    exec: (sql) => admin.query(sql),
    close: async () => {
      await db.destroy();
      await admin.query(`drop database ${name}`);
      await admin.end();
    },
  };
}
