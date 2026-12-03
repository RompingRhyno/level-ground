import { revalidatePath, revalidateTag } from "next/cache";
import { prisma } from "./prisma";
import { FOOTER_PAGE_SLUG } from "./pages";
import type { PageSection } from "@/types/sections";

/**
 * Central cache-invalidation helpers.
 *
 * Two layers must be invalidated together:
 *   - the data layer: `unstable_cache` entries in `src/lib/*.ts`, keyed by tags
 *   - the HTML layer: the rendered route, keyed by path
 *
 * Every mutation route builds a plan with `revalidationPlan(...)` and applies it with
 * `applyRevalidationPlan(...)`, so the set of invalidated tags/paths is testable in isolation.
 */

export type RevalidationPlan = { tags: string[]; paths: string[]; layout?: boolean };

export type Mutation =
  | { kind: "asset:created" }
  | { kind: "asset:updated"; assetId: string; folderChanged: boolean }
  | { kind: "asset:deleted"; pageSlugs: string[] }
  | { kind: "asset:reordered"; folder: string | null }
  | { kind: "folder:created" }
  | { kind: "folder:updated"; slug: string; previousSlug?: string }
  | { kind: "folder:deleted"; slug: string }
  | { kind: "folders:reordered" }
  | { kind: "page:saved"; slug: string }
  | { kind: "page:deleted"; slug: string }
  | { kind: "pages:reordered" }
  | { kind: "tag:changed"; folderSlugs?: string[] }
  | { kind: "service:changed"; pageSlug: string };

/** Route for a page slug. `home` renders at `/`, never `/home`. */
export function pathForSlug(slug: string): string {
  return slug === "home" ? "/" : `/${slug}`;
}

/** Stable path for a collection detail page (`/projects/<folderSlug>`). */
export function pathForEntity(routeBase: string, slug: string): string {
  const base = routeBase.replace(/^\/+|\/+$/g, "");
  return `/${base}/${slug}`;
}

function merge(...plans: RevalidationPlan[]): RevalidationPlan {
  return {
    tags: [...new Set(plans.flatMap((p) => p.tags))],
    paths: [...new Set(plans.flatMap((p) => p.paths))],
    ...(plans.some((p) => p.layout) ? { layout: true } : {}),
  };
}

/** Add the collection-index pages (e.g. `/projects`, plus `home` when it embeds a reference index). */
function planForCollectionPages(slugs: string[]): RevalidationPlan {
  return {
    tags: slugs.map((slug) => `page:${slug}`),
    paths: slugs.map(pathForSlug),
  };
}

/** Pages whose sections reference the collection index (names, tags, covers, order). */
export function pagesReferencingCollections(): Promise<string[]> {
  return prisma.page
    .findMany({ select: { slug: true, sections: true } })
    .then((pages) =>
      pages
        .filter((p) =>
          ((p.sections as unknown as PageSection[]) ?? []).some((s) => s.type === "collection-index"),
        )
        .map((p) => p.slug),
    );
}

/** Pages whose sections contain a dynamic gallery — their rendered output depends on asset data. */
export function pagesWithDynamicGalleries(): Promise<string[]> {
  return prisma.page
    .findMany({ select: { slug: true, sections: true } })
    .then((pages) =>
      pages
        .filter((p) =>
          ((p.sections as unknown as PageSection[]) ?? []).some(
            (s) => s.type === "gallery" && (s as { mode?: string }).mode === "dynamic",
          ),
        )
        .map((p) => p.slug),
    );
}

/** Route bases of primary collection-index sections — detail pages live under these. */
async function collectionRouteBases(): Promise<{ routeBase: string; source: "folders" | "tags" }[]> {
  const pages = await prisma.page.findMany({ select: { sections: true } });
  const found: { routeBase: string; source: "folders" | "tags" }[] = [];
  for (const page of pages) {
    for (const section of (page.sections as any[]) ?? []) {
      if (section?.type === "collection-index" && (section.mode ?? "primary") === "primary") {
        const base = String(section.routeBase ?? "").replace(/^\/+/, "");
        if (base && !found.some((f) => f.routeBase === base)) {
          found.push({ routeBase: base, source: section.source ?? "folders" });
        }
      }
    }
  }
  return found;
}

/** Detail-page paths affected by a folder slug (uses each primary collection route base). */
async function detailPathsForFolders(slugs: string[]): Promise<string[]> {
  const bases = await collectionRouteBases();
  const paths: string[] = [];
  for (const { routeBase, source } of bases) {
    if (source !== "folders") continue;
    for (const slug of slugs) paths.push(pathForEntity(routeBase, slug));
  }
  return paths;
}

/** Build the full invalidation plan for a mutation. */
export async function revalidationPlan(mutation: Mutation): Promise<RevalidationPlan> {
  const collectionPages = await pagesReferencingCollections();
  const collections = () => planForCollectionPages(collectionPages);

  switch (mutation.kind) {
    case "asset:created":
    case "asset:reordered": {
      // New/removed images change folder covers and dynamic gallery contents. Both are cached under
      // `folders` (getFolderCovers / getTagsByFolderSlugs) as well as baked into rendered pages.
      const dynamicPages = await pagesWithDynamicGalleries();
      return merge({ tags: ["folders"], paths: [] }, planForCollectionPages(dynamicPages), collections());
    }

    case "asset:updated": {
      // A move changes the object key, and therefore publicUrl — covers and every dynamic gallery
      // that can include the asset change with it.
      const folders = { tags: ["folders"], paths: [] };
      if (mutation.folderChanged) {
        const dynamicPages = await pagesWithDynamicGalleries();
        return merge(folders, planForCollectionPages(dynamicPages), collections());
      }
      // Rename / alt only: the pages that display this asset, plus every dynamic gallery (those
      // write no MediaUsage rows by design, so the table alone cannot be the whole plan) and the
      // folder covers, whose URL just changed.
      const rows = await prisma.mediaUsage.findMany({
        where: { assetId: mutation.assetId },
        select: { pageSlug: true },
      });
      const dynamicPages = await pagesWithDynamicGalleries();
      return merge(
        folders,
        planForCollectionPages(rows.map((r) => r.pageSlug)),
        planForCollectionPages(dynamicPages),
      );
    }

    case "asset:deleted": {
      const dynamicPages = await pagesWithDynamicGalleries();
      return merge(
        { tags: ["folders"], paths: [] },
        planForCollectionPages(mutation.pageSlugs),
        planForCollectionPages(dynamicPages),
        collections(),
      );
    }

    case "folder:created":
    case "folder:updated":
    case "folder:deleted":
    case "folders:reordered": {
      const slugs = mutation.kind === "folder:updated" || mutation.kind === "folder:deleted" ? [mutation.slug] : [];
      const tags = ["folders", ...slugs.map((s) => `folder:${s}`)];
      const paths = ["/projects", "/sitemap.xml", ...(await detailPathsForFolders(slugs))];
      if (mutation.kind === "folder:updated" && mutation.previousSlug && mutation.previousSlug !== mutation.slug) {
        tags.push(`folder:${mutation.previousSlug}`);
        paths.push(...(await detailPathsForFolders([mutation.previousSlug])));
      }
      return merge({ tags, paths }, collections());
    }

    case "page:saved":
    case "page:deleted": {
      // The footer's Page row renders in the layout of every route, so a footer save has to flush
      // the whole layout — the tag alone would only refresh the data, leaving the static HTML stale.
      const isFooter = mutation.slug === FOOTER_PAGE_SLUG;
      return merge(
        {
          tags: [`page:${mutation.slug}`, "global:nav", "global:pages", ...(isFooter ? ["global:footer"] : [])],
          paths: [pathForSlug(mutation.slug), "/", "/sitemap.xml"],
          ...(isFooter ? { layout: true } : {}),
        },
        collections(),
      );
    }

    case "tag:changed": {
      // Renaming or deleting a tag rewrites Folder.tags, and the folder→tag membership is cached
      // under `folders` alongside the folder list itself. The folders whose alts were regenerated
      // keep their rendered detail pages until their own paths are purged.
      const folderSlugs = mutation.folderSlugs ?? [];
      return merge(
        {
          tags: ["tags", "folders", ...folderSlugs.map((slug) => `folder:${slug}`)],
          paths: [
            "/sitemap.xml",
            ...(folderSlugs.length ? await detailPathsForFolders(folderSlugs) : []),
          ],
        },
        collections(),
      );
    }

    case "service:changed": {
      // Creating a service writes the Service row and appends a gallery section to its group page;
      // the service vocabulary also renders as the first-level filter on the collection index.
      return merge(
        {
          tags: ["global:services", "global:pages", `page:${mutation.pageSlug}`],
          paths: [pathForSlug(mutation.pageSlug), "/sitemap.xml"],
        },
        collections(),
      );
    }

    case "pages:reordered":
      // The nav is rendered by the layout on every route, so a reorder has to flush the layout.
      return { tags: ["global:nav", "global:pages"], paths: ["/"], layout: true };

    default:
      return { tags: [], paths: [] };
  }
}

/**
 * Every tag and path the public caches are keyed by, for a manual purge.
 *
 * Use after a write the deployment could not invalidate: a local dev session, a `scripts/*.ts` run,
 * psql, a point-in-time restore, or a build that read a warm data-cache entry. `layout: true` flushes
 * every rendered route; the tags flush the data cache, which a layout purge alone does not reach, and
 * `/sitemap.xml` is a metadata route outside the layout tree.
 */
export async function fullRevalidationPlan(): Promise<RevalidationPlan> {
  const [pages, folders] = await Promise.all([
    prisma.page.findMany({ select: { slug: true } }),
    prisma.folder.findMany({ select: { slug: true } }),
  ]);

  const tags = [
    "folders",
    "tags",
    "global:nav",
    "global:pages",
    "global:footer",
    "global:services",
    ...pages.map((page) => `page:${page.slug}`),
    ...folders.map((folder) => `folder:${folder.slug}`),
  ];

  const paths = [
    "/",
    "/sitemap.xml",
    ...pages.filter((page) => page.slug !== "home").map((page) => pathForSlug(page.slug)),
    ...(await detailPathsForFolders(folders.map((folder) => folder.slug))),
  ];

  return {
    tags: [...new Set(tags)],
    paths: [...new Set(paths)],
    layout: true,
  };
}

/** Run one invalidation call, retrying once; returns the failure label or null. */
function attempt(label: string, run: () => void): string | null {
  for (let tries = 0; tries < 2; tries++) {
    try {
      run();
      return null;
    } catch (err) {
      if (tries === 0) continue;
      console.error(`[revalidate] FAILED ${label}`, err instanceof Error ? err.message : err);
    }
  }
  return label;
}

/**
 * Execute a plan. Logs one line so prod behaviour is verifiable from the logs.
 *
 * Failures are collected rather than thrown: every mutation route has already committed by the time
 * this runs, so throwing would turn a stale cache into a 500 for a write that succeeded. The failed
 * labels are logged and returned, which is what makes a missed purge visible instead of silent.
 */
export function applyRevalidationPlan(
  plan: RevalidationPlan,
  label?: string,
): RevalidationPlan & { failures: string[] } {
  const failures: string[] = [];

  for (const tag of plan.tags) {
    const failed = attempt(`tag:${tag}`, () => revalidateTag(tag, {}));
    if (failed) failures.push(failed);
  }
  if (plan.layout) {
    const failed = attempt("layout:/", () => revalidatePath("/", "layout"));
    if (failed) failures.push(failed);
  }
  for (const path of plan.paths) {
    const failed = attempt(`path:${path}`, () => revalidatePath(path));
    if (failed) failures.push(failed);
  }

  if (label) console.info(`[revalidate] ${label}`, JSON.stringify({ ...plan, failures }));
  return { ...plan, failures };
}

/** Convenience: plan + apply in one call. */
export async function revalidateFor(mutation: Mutation, label?: string): Promise<RevalidationPlan> {
  return applyRevalidationPlan(await revalidationPlan(mutation), label ?? mutation.kind);
}
