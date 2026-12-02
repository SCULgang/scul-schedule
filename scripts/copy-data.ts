// Copies the scheduler's data from Supabase to MySQL (README → Moving to sculdb):
//   SOURCE_URL=postgres://… TARGET_URL=mysql://… npm run copy-data
// The target's tables must exist and be empty. Sign-ins aren't copied: pilots sign in again.
import { pathToFileURL } from "node:url";
import { Kysely, MysqlDialect, PostgresDialect } from "kysely";
import { createPool } from "mysql2";
import pg from "pg";
import type { SchedulerDB } from "../supabase/functions/_shared/scheduler/core.ts";

const TABLES = [
  "scheduler_pilot",
  "scheduler_schedule",
  "scheduler_invitee",
  "scheduler_answer",
  "scheduler_response",
] as const;

/** Copies every table, all or nothing, and checks the row counts. Returns the counts. */
export async function copyData(source: Kysely<SchedulerDB>, target: Kysely<SchedulerDB>) {
  // One snapshot, so the tables agree with each other.
  const data = await source
    .transaction()
    .setIsolationLevel("repeatable read")
    .execute(async (trx) => {
      const read: { table: (typeof TABLES)[number]; rows: object[] }[] = [];
      for (const table of TABLES) read.push({ table, rows: await trx.selectFrom(table).selectAll().execute() });
      return read;
    });

  return target.transaction().execute(async (trx) => {
    const counts: Record<string, number> = {};
    for (const { table } of data) {
      if (await trx.selectFrom(table).selectAll().limit(1).executeTakeFirst()) {
        throw new Error(`${table} isn't empty on the target, so nothing was copied`);
      }
    }
    for (const { table, rows } of data) {
      for (let i = 0; i < rows.length; i += 500) {
        // The rows were read from the same table, so their types match.
        await trx
          .insertInto(table)
          .values(rows.slice(i, i + 500) as never)
          .execute();
      }
      const copied = (await trx.selectFrom(table).selectAll().execute()).length;
      if (copied !== rows.length) throw new Error(`${table}: ${rows.length} rows read but ${copied} written`);
      counts[table] = copied;
    }
    return counts;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { SOURCE_URL, TARGET_URL } = process.env;
  if (!SOURCE_URL?.startsWith("postgres") || !TARGET_URL?.startsWith("mysql://")) {
    console.error("Set SOURCE_URL (postgres://…) and TARGET_URL (mysql://…)");
    process.exit(1);
  }
  const source = new Kysely<SchedulerDB>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: SOURCE_URL }) }),
  });
  const target = new Kysely<SchedulerDB>({
    dialect: new MysqlDialect({ pool: createPool({ uri: TARGET_URL, charset: "utf8mb4" }) }),
  });
  try {
    console.table(await copyData(source, target));
  } finally {
    await source.destroy();
    await target.destroy();
  }
}
