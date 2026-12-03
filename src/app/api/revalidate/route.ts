import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { applyRevalidationPlan, fullRevalidationPlan, type RevalidationPlan } from "@/lib/revalidate";
import { requireSession } from "@/lib/api-auth";

/**
 * Manual cache purge.
 *
 * The public site is cached by tag and never expires on a clock (src/lib/cache.ts), so anything that
 * writes the database outside the deployed admin — a local dev session, a `scripts/*.ts` run, psql, a
 * point-in-time restore — must say so here afterwards. `scripts/revalidate.mjs` and the Admin →
 * Settings button both call this route.
 *
 *   POST /api/revalidate                     → purge everything (the safe default)
 *   POST /api/revalidate {"tags":["page:home"],"paths":["/"]}
 *   POST /api/revalidate {"layout":true}     → every rendered route
 *
 * Auth: an admin session cookie, or `Authorization: Bearer $CRON_SECRET` for scripts. The proxy
 * cannot verify a cookie, so this path is on its passthrough list and the check below is the gate.
 */
export const dynamic = "force-dynamic";

const MAX_ITEMS = 200;
const MAX_LENGTH = 512;

function bearerAuthorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Accept only short strings; anything else is dropped rather than forwarded to the cache API. */
function readList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= MAX_LENGTH)
    .slice(0, MAX_ITEMS);
}

export async function POST(request: Request) {
  const session = await requireSession();
  const bearer = session ? false : bearerAuthorised(request);
  if (!session && !bearer) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const tags = readList(body.tags);
  const paths = readList(body.paths);
  const layout = body.layout === true;

  let plan: RevalidationPlan;
  if (tags.length || paths.length || layout) {
    plan = { tags, paths, ...(layout ? { layout: true } : {}) };
  } else {
    // No explicit selection (or `{"all": true}`): the full purge.
    plan = await fullRevalidationPlan();
  }

  const who = session ? `session:${session.user.email ?? session.user.id}` : "bearer";
  const applied = applyRevalidationPlan(plan, `api:purge:${who}`);

  return NextResponse.json({
    ok: applied.failures.length === 0,
    tags: applied.tags.length,
    paths: applied.paths.length,
    layout: Boolean(applied.layout),
    failures: applied.failures,
  });
}
