import { drizzle } from "drizzle-orm/d1";
import * as schema from "./schema";

function createDrizzleDb(d1: D1Database) {
  return drizzle(d1, { schema });
}

export type CirqueDb = ReturnType<typeof createDrizzleDb>;

const dbByBinding = new WeakMap<D1Database, CirqueDb>();

export function createDb(d1: D1Database): CirqueDb {
  let cached = dbByBinding.get(d1);
  if (!cached) {
    cached = createDrizzleDb(d1);
    dbByBinding.set(d1, cached);
  }
  return cached;
}
