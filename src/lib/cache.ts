/**
 * Lifetime for the cached public reads (`unstable_cache` in folders/tags/pages/services-db).
 *
 * Deliberately **off**: freshness comes from cache tags, not from a clock. Every mutation route
 * builds a `revalidationPlan()` and applies it, so an edit through the deployed admin reaches the
 * public site on the next request. The 300 s window that used to live here existed only as a
 * backstop for writes the deployment cannot see — a local dev session, a `scripts/*.ts` run, psql,
 * a point-in-time restore — and for a `next build` that finds a warm entry and bakes it into the
 * HTML. It cost real money: every re-render opens a Postgres connection, and Neon bills the compute
 * for five minutes after the last connection closes, so a 300 s window kept the database awake for
 * roughly half of every day (docs/caching-strategy.md has the arithmetic).
 *
 * Out-of-band writes are now purged explicitly: `POST /api/revalidate`, `node scripts/revalidate.mjs`,
 * or Admin → Settings → Purge caches. A number is still accepted if a self-healing backstop is ever
 * wanted; every wake costs 0.021 CU-hrs, and the tag plans are asserted in check-media-lib.ts.
 */
export const CACHE_REVALIDATE: number | false = false;
