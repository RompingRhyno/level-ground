import type { PageConfig } from "@/types/sections";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { CACHE_REVALIDATE } from "./cache";
import { prisma } from "./prisma";

/**
 * Map DB record to `PageConfig` shape.
 */
function mapDbPageToConfig(db: any): PageConfig {
  return {
    slug: db.slug,
    label: db.label,
    sections: db.sections as PageConfig["sections"],
    type: db.type ?? "page",
    navPill: db.navPill ?? false,
    jumpToTop: db.jumpToTop ?? false,
    alternateSections: db.alternateSections ?? false,
    metaTitle: db.metaTitle ?? null,
    metaDescription: db.metaDescription ?? null,
  };
}

export async function getPages(): Promise<PageConfig[]> {
  const dbPages = await prisma.page.findMany({ orderBy: [{ order: "asc" }, { id: "asc" }] });
  return dbPages.map(mapDbPageToConfig);
}

export function getNavPages(): Promise<Pick<PageConfig, "slug" | "label" | "navPill">[]> {
  return unstable_cache(
    async () => {
      const dbPages = await prisma.page.findMany({
        orderBy: [{ order: "asc" }, { id: "asc" }],
        select: { slug: true, label: true, navPill: true },
        where: { type: "page" },
      });
      return dbPages as Pick<PageConfig, "slug" | "label" | "navPill">[];
    },
    ["nav-pages"],
    { tags: ["global:nav"], revalidate: CACHE_REVALIDATE }
  )();
}

/**
 * The page row for a slug.
 *
 * `cache()` memoises per request: `generateMetadata` and the page component both ask for the same
 * slug, and `unstable_cache` is not deduplicated within a render (unlike `fetch`), so without it a
 * detail render pays two data-cache reads.
 */
export const getPageBySlug = cache((slug: string): Promise<PageConfig | null> => {
  return unstable_cache(
    async () => {
      const dbPage = await prisma.page.findUnique({ where: { slug } });
      if (!dbPage) return null;
      return mapDbPageToConfig(dbPage);
    },
    [`page-${slug}`],
    { tags: [`page:${slug}`], revalidate: CACHE_REVALIDATE }
  )();
});

/** The footer's Page row: edited like a page, never a route, nav entry or sitemap URL. */
export const FOOTER_PAGE_SLUG = "footer";

/**
 * The footer's content, read by the site layout on every page. Tagged `global:footer` as well as
 * `page:footer` so a footer save can flush the layout without flushing each page individually.
 */
export function getFooterConfig(): Promise<PageConfig | null> {
  return unstable_cache(
    async () => {
      const dbPage = await prisma.page.findUnique({ where: { slug: FOOTER_PAGE_SLUG } });
      if (!dbPage) return null;
      return mapDbPageToConfig(dbPage);
    },
    ["footer-page"],
    { tags: ["global:footer", `page:${FOOTER_PAGE_SLUG}`], revalidate: CACHE_REVALIDATE }
  )();
}

/** Sets the `order` of each page by the position of its slug in the provided array. */
export async function reorderPages(slugs: string[]): Promise<void> {
  await Promise.all(
    slugs.map((slug, i) => prisma.page.update({ where: { slug }, data: { order: i } }))
  );
}

/**
 * Finds the collection-index config whose routeBase matches the given slug segment (e.g. "projects"
 * matches routeBase "/projects" or "projects"). Returns the source and detailTemplateSlug needed to
 * render the page.
 *
 * Cached under `global:pages` (any page save can add or change a collection-index section) and
 * memoised per request: `generateMetadata` and the component both call it for the same segment, and
 * the scan reads every page's sections.
 */
export const getCollectionRouteConfig = cache(
  (collectionSlug: string): Promise<{ source: "folders" | "tags"; detailTemplateSlug: string } | null> => {
    return unstable_cache(
      async () => {
        const pages = await prisma.page.findMany({ select: { sections: true } });
        for (const page of pages) {
          const sections = page.sections as any[];
          for (const section of sections) {
            if (section.type === "collection-index" && section.detailTemplateSlug && (section.mode ?? "primary") === "primary") {
              const routeBase = (section.routeBase as string ?? "").replace(/^\//, "");
              if (routeBase === collectionSlug) {
                return {
                  source: section.source ?? "folders",
                  detailTemplateSlug: section.detailTemplateSlug,
                };
              }
            }
          }
        }
        return null;
      },
      [`collection-route-${collectionSlug}`],
      { tags: ["global:pages"], revalidate: CACHE_REVALIDATE }
    )();
  }
);

/**
 * Slugs the public `[slug]` route may serve — every Page row except the footer (which is a global
 * block, not a route). Used to 404 unknown slugs before `getPageBySlug` caches a null entry for them;
 * a page created in the admin appears here because `global:pages` is busted on save.
 */
export function getRoutablePageSlugs(): Promise<string[]> {
  return unstable_cache(
    async () => {
      const rows = await prisma.page.findMany({
        where: { type: { not: "footer" } },
        select: { slug: true },
      });
      return rows.map((row) => row.slug);
    },
    ["routable-page-slugs"],
    { tags: ["global:pages"], revalidate: CACHE_REVALIDATE }
  )();
}

/**
 * The slug of the first page that carries a `collection-index` section (e.g. `projects`) — what the
 * tag pills link to. Cached under `global:pages`; it only changes when a page's sections do.
 */
export function getCollectionIndexPageSlug(): Promise<string | null> {
  return unstable_cache(
    async () => {
      const pages = await prisma.page.findMany({
        select: { slug: true, sections: true },
        orderBy: [{ order: "asc" }, { id: "asc" }],
      });
      for (const page of pages) {
        if (((page.sections as any[]) ?? []).some((s) => s?.type === "collection-index")) {
          return page.slug;
        }
      }
      return null;
    },
    ["collection-index-page-slug"],
    { tags: ["global:pages"], revalidate: CACHE_REVALIDATE }
  )();
}

/**
 * Route bases that have a primary collection-index section (e.g. `projects`). The detail route uses
 * this to reject an unknown first segment before it asks for that segment's config.
 */
export function getCollectionRouteBases(): Promise<{ routeBase: string; source: "folders" | "tags" }[]> {
  return unstable_cache(
    async () => {
      const pages = await prisma.page.findMany({ select: { sections: true } });
      const found: { routeBase: string; source: "folders" | "tags" }[] = [];
      for (const page of pages) {
        for (const section of (page.sections as any[]) ?? []) {
          if (section?.type === "collection-index" && (section.mode ?? "primary") === "primary") {
            const routeBase = String(section.routeBase ?? "").replace(/^\/+/, "");
            if (routeBase && !found.some((f) => f.routeBase === routeBase)) {
              found.push({ routeBase, source: section.source ?? "folders" });
            }
          }
        }
      }
      return found;
    },
    ["collection-route-bases"],
    { tags: ["global:pages"], revalidate: CACHE_REVALIDATE }
  )();
}

/** Returns routeBase of the first primary collection-index found across all pages. */
export function getPrimaryCollectionRouteBase(): Promise<string | null> {
  return unstable_cache(
    async () => {
      const pages = await prisma.page.findMany({ select: { sections: true } });
      for (const page of pages) {
        const sections = page.sections as any[];
        for (const section of sections) {
          if (section.type === "collection-index" && (section.mode ?? "primary") === "primary") {
            const base = (section.routeBase as string ?? "").replace(/^\//, "");
            if (base) return `/${base}`;
          }
        }
      }
      return null;
    },
    ["primary-collection-route-base"],
    { tags: ["global:pages"], revalidate: CACHE_REVALIDATE }
  )();
}

/** Returns all non-template page slugs for generateStaticParams. */
export async function getAllPageSlugs(): Promise<string[]> {
  const dbPages = await prisma.page.findMany({
    where: { type: "page" },
    select: { slug: true },
  });
  return dbPages.map((p) => p.slug);
}

/** Returns all 2-segment collection detail paths for generateStaticParams. */
export async function getAllCollectionRoutes(): Promise<{ path: [string, string] }[]> {
  const pages = await prisma.page.findMany({
    where: { type: "page" },
    select: { sections: true },
  });

  const routes: { path: [string, string] }[] = [];

  for (const page of pages) {
    const sections = page.sections as any[];
    for (const section of sections) {
      if (
        section.type === "collection-index" &&
        section.detailTemplateSlug &&
        ((section.mode ?? "primary") === "primary")
      ) {
        const routeBase = (section.routeBase as string ?? "").replace(/^\//, "");
        const source: "folders" | "tags" = section.source ?? "folders";

        if (source === "folders") {
          const folders = await prisma.folder.findMany({
            select: { slug: true },
            where: { slug: { not: "" }, hidden: false },
          });
          for (const f of folders) {
            routes.push({ path: [routeBase, f.slug] });
          }
        } else {
          const tags = await prisma.tag.findMany({
            select: { slug: true },
            where: { slug: { not: "" } },
          });
          for (const t of tags) {
            routes.push({ path: [routeBase, t.slug] });
          }
        }
      }
    }
  }

  return routes;
}

export async function upsertPage(page: PageConfig) {

  // sections stored as JSON
  const sections = page.sections;
  // A caller that omits a field must NOT reset it. The editor's payload predates several fields,
  // so a save from a stale tab would silently clear them — that is how the projects-detail
  // template became a nav-visible page, and how the nav pill on Contact got unset.
  const existing = await prisma.page.findUnique({
    where: { slug: page.slug },
    select: {
      type: true, navPill: true, jumpToTop: true, alternateSections: true,
      metaTitle: true, metaDescription: true,
    },
  });
  const type = page.type ?? existing?.type ?? "page";
  const navPill = page.navPill ?? existing?.navPill ?? false;
  const jumpToTop = page.jumpToTop ?? existing?.jumpToTop ?? false;
  const alternateSections = page.alternateSections ?? existing?.alternateSections ?? false;
  // `undefined` means "not sent" (keep); an explicit null means "cleared".
  const metaTitle = page.metaTitle === undefined ? existing?.metaTitle ?? null : page.metaTitle;
  const metaDescription =
    page.metaDescription === undefined ? existing?.metaDescription ?? null : page.metaDescription;

  const result = await prisma.page.upsert({
    where: { slug: page.slug },
    create: {
      slug: page.slug, label: page.label, sections, type, navPill,
      jumpToTop,
      alternateSections,
      metaTitle, metaDescription,
    },
    update: {
      label: page.label, sections, type, navPill,
      jumpToTop,
      alternateSections,
      metaTitle, metaDescription,
    },
  });

  return mapDbPageToConfig(result);
}

/**
 * For every collection-index section in the given section list, ensures a
 * template page with type "template" exists for its `detailTemplateSlug`.
 * Creates missing templates with an empty sections array; never overwrites
 * an existing page.
 */
export async function ensureCollectionTemplates(
  sections: PageConfig["sections"]
): Promise<string[]> {
  // Build slug → source map from all collection-index sections
  const slugToSource = new Map<string, "folders" | "tags">();
  sections
    .filter((s: any) => s.type === "collection-index" && s.detailTemplateSlug)
    .forEach((s: any) => {
      if (!slugToSource.has(s.detailTemplateSlug)) {
        slugToSource.set(s.detailTemplateSlug, s.source ?? "folders");
      }
    });

  if (!slugToSource.size) return [];

  const created: string[] = [];
  for (const [slug, source] of slugToSource) {
    const label = slug
      .split("-")
      .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
    const result = await prisma.page.upsert({
      where: { slug },
      create: { slug, label, sections: [{ type: "collection-item", source, layout: "grid", lightbox: true }] as any, type: "template" },
      update: { type: "template" }, // correct type even if page pre-existed with wrong type
    });
    if (result.type === "template") created.push(slug);
  }
  return created;
}
