#!/usr/bin/env node
/**
 * Purge the deployed site's caches after a write made outside the admin.
 *
 *   node scripts/revalidate.mjs                          # everything (safe default)
 *   node scripts/revalidate.mjs --tag=page:home --path=/
 *   node scripts/revalidate.mjs --url=https://example.com
 *
 * The public site is cached by tag and never expires on a clock (src/lib/cache.ts), so a local
 * admin session, a tsx script, psql or a restore must end with a call here or the deployed HTML
 * keeps serving the old row. Reads REVALIDATE_URL (falls back to NEXT_PUBLIC_BASE_URL) and
 * CRON_SECRET from .env.local; the same endpoint accepts an admin session cookie for the UI.
 */
import { config } from "dotenv";

config({ path: ".env.local" });
config({ path: ".env" });

const args = process.argv.slice(2);
const values = (name) =>
  args.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));
const value = (name) => values(name).at(-1);

const rawBase = (value("url") ?? process.env.REVALIDATE_URL ?? process.env.NEXT_PUBLIC_BASE_URL ?? "")
  .trim()
  .replace(/\/+$/, "");
if (!rawBase) {
  console.error("No target: set REVALIDATE_URL or NEXT_PUBLIC_BASE_URL, or pass --url=https://…");
  process.exit(1);
}
const base = /^https?:\/\//.test(rawBase) ? rawBase : `https://${rawBase}`;

const secret = process.env.CRON_SECRET;
if (!secret) {
  console.error("CRON_SECRET is not set — it authenticates the purge.");
  process.exit(1);
}

const tags = values("tag");
const paths = values("path");
const body = tags.length || paths.length ? { tags, paths } : { all: true };

const res = await fetch(`${base}/api/revalidate`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
  body: JSON.stringify(body),
});

const text = await res.text();
console.log(`${res.status} ${base}/api/revalidate`);
console.log(text);

if (!res.ok) process.exit(1);

try {
  const out = JSON.parse(text);
  if (Array.isArray(out.failures) && out.failures.length) {
    console.error(`purge incomplete: ${out.failures.join(", ")}`);
    process.exit(1);
  }
} catch {
  // Non-JSON success body: nothing more to check.
}
