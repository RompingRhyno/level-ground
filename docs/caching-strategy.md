# Caching strategy

How the public site is cached, what invalidates it, and what to do when something writes the database
without going through the admin. Written 2026-12-03, when the 300 s time window was removed.

## The rule

**Reads are cached by tag. Writes purge their own tags. Nothing expires on a clock.**

`CACHE_REVALIDATE = false` (`src/lib/cache.ts`). A page or data entry stays cached until a mutation
route says otherwise. That is deliberate: every re-render opens a Postgres connection, and Neon bills
the compute for five minutes after the last one closes (0.021 CU-hrs). A 300 s window meant the
database was awake for roughly half of every day on a site that edits a handful of times a month.
See `references/neon-compute-usage.md` in the level-ground skill for the arithmetic and measurements.

The consequence is that a missed purge is permanent instead of a five-minute blip. The tag plans are
the correctness mechanism, and `scripts/check-media-lib.ts` asserts them.

## Layers

| layer | what it holds | purged by |
|---|---|---|
| Vercel route cache | rendered HTML/RSC per route | `revalidatePath`, mutation plans |
| Next data cache | `unstable_cache` results (SQL reads) | `revalidateTag`, mutation plans |
| Postgres | the truth | — |

A cache HIT costs no function invocation and no connection. The first request after a purge
re-renders and re-queries; a *miss without a purge* does not happen on a timer.

## Tag map

| tag | read behind it | busted by |
|---|---|---|
| `global:nav` | `getNavPages` | page save/delete, page reorder |
| `global:footer` | `getFooterConfig` | footer page save (layout-wide) |
| `global:pages` | `getPrimaryCollectionRouteBase`, `getRoutablePageSlugs`, `getCollectionRouteBases`, `getCollectionIndexPageSlug`, `getCollectionRouteConfig` | page save/delete, page reorder, service creation |
| `page:<slug>` | `getPageBySlug`, footer, templates | page save/delete, service creation (its group page) |
| `folders` | `getVisibleFolders`, `getFolders`, `getFolderCovers`, `getTagsByFolderSlugs`, `getGalleryData`, `getCollectionItemData`, `getVideoMeta` | folder create/update/delete/reorder, **every asset mutation**, tag change |
| `folder:<slug>` | `getFolderBySlug` | folder update/delete, tag change affecting that folder |
| `tags` | `getTags` | tag create/rename/delete |
| `global:services` | `getServices` | service creation |

`folders` is intentionally broad: folder covers, the folder→tag membership behind the `/projects`
filter, a gallery's assets and a project page's assets are all derived from the same rows, so any
asset write or tag write can change any of them. That is what lets a warm render execute no query.

## Reads that still query

Only two public reads now bypass the data cache:

- `src/app/sitemap.ts` — raw Prisma, but the route is prerendered and only re-rendered by
  `revalidatePath("/sitemap.xml")` (page/folder mutations and the manual purge).
- Unknown paths are rejected against cached slug lists before any lookup: `[slug]` checks
  `getRoutablePageSlugs()`, and `[slug]/[entitySlug]` checks `getCollectionRouteBases()`. A
  bot-invented URL therefore 404s without a query and without creating a `page-<slug>` entry.

`getPageBySlug`, `getFolderBySlug`, `getCollectionRouteConfig`, `getCollectionItemData` and
`getGalleryData` are wrapped in React `cache()` as well, so the two calls a detail request makes
(`generateMetadata` + the component) share one data-cache read.

## Purging

Three entry points, one plan (`fullRevalidationPlan()` / `revalidationPlan()` in `src/lib/revalidate.ts`):

```bash
# everything (the safe default)
node scripts/revalidate.mjs

# one page, or an arbitrary plan
node scripts/revalidate.mjs --tag=page:home --path=/

# another host (defaults to NEXT_PUBLIC_BASE_URL)
node scripts/revalidate.mjs --url=https://levelgroundlandscape.com
```

`POST /api/revalidate` accepts the same body shape directly:

```json
{ "tags": ["page:home"], "paths": ["/"] }
{ "layout": true }
{}                        // full purge
```

Auth is an admin session cookie (the Settings button) or `Authorization: Bearer $CRON_SECRET`
(scripts). The proxy passes this path through because it cannot verify a cookie; the route does.

In the admin: **Settings → Site cache → Purge caches**.

**When to purge**

- After any write made outside the deployed admin: a local `next dev` session, `npx tsx scripts/…`,
  `psql`, a data migration.
- After a point-in-time restore or branch reset — nothing about a restore looks like an edit, so this
  is the one that gets forgotten.
- After a build that may have read a warm data-cache entry (see below).

A deploy is **not** a purge: `unstable_cache` entries persist across deployments, and an entry is
only re-keyed when the cached function's source changes.

## Rules for adding a cached read

1. Wrap it in `unstable_cache` with `CACHE_REVALIDATE` and at least one tag.
2. Add that tag to **every** mutation kind that can change the rows — including indirect ones
   (a tag rename rewrites `Folder.tags`; an asset rename changes `publicUrl`, which is a cover).
3. Add an assertion to `scripts/check-media-lib.ts` for each such mutation.
4. If the helper is called more than once per render, wrap it in `React.cache()`.
5. Keep entries under 2 MB and 128 tags (Vercel limits).
6. Do not call `revalidateTag` / `revalidatePath` directly in a route — extend the plan instead, so
   the assertion suite covers it.

## Failure behaviour

`applyRevalidationPlan()` retries each tag/path once, logs `[revalidate] FAILED <label>`, and returns
`failures`. Routes do not throw after a commit: a write that succeeded must not answer 500 because a
purge failed. The admin Settings button reports `?purgeError=1` when the full purge has failures; the
API returns `{ ok: false, failures: [...] }`.

Search the deployment logs for `[revalidate]` to see every plan that ran and whether it completed.

## Acceptance test

To prove a change did not reintroduce a periodic read:

```bash
t0:      psql "$DATABASE_URL" -c "select pg_postmaster_start_time()"   # wakes the compute
t0+1..3: browse every public route once, no admin actions
t0+6:    psql "$DATABASE_URL" -c "select pg_postmaster_start_time()"
```

`start == t0+6` means the browsing caused no wake (the compute suspended at t0+5 as intended);
`start == t0` means something still queries on a plain page view.
