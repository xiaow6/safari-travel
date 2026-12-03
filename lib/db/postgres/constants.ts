/**
 * The schema version this code requires. It must equal the highest file in
 * `db/migrations/` (a unit test enforces it): add a migration, bump this.
 * The application refuses to start against any other version and never
 * migrates by itself; run `npm run db:migrate`.
 */
export const EXPECTED_SCHEMA_VERSION = 2;

/**
 * Session-level advisory lock held by the one application process (and by
 * the migration and import scripts) that may write the database.
 */
export const STORE_LOCK_KEY = "4207117151937621001";
