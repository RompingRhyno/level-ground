import { unstable_cache } from "next/cache";
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import type { GallerySection } from "@/types/sections";
import { CACHE_REVALIDATE } from "./cache";
import { prisma } from "./prisma";
import { resolveTransitions } from "./transition-db";
import type { ResolvedTransition } from "./transition";

/**
 * Data assembly for a `gallery` section.
 *
 * The section reads assets, their folders' tags and every transition group's members — four to six
 * queries on a page that changes only when the library does. All of it is cached as one entry keyed by
 * the section's *inputs* (mode, the hand-picked ids in order, the folder/tag filter, the tag-display
 * config), so a warm render executes no query at all. `folders` covers the asset rows, folder rows and
 * tags; every asset mutation busts it.
 */

export type GalleryAsset = {
  id: string;
  publicUrl: string | null;
  alt: string | null;
  folder: string | null;
  meta: unknown;
  width: number | null;
  height: number | null;
};

export type GalleryTag = { slug: string; name: string; service: string | null };

export type GalleryProject = {
  name: string;
  slug: string;
  description: string | null;
  tags: GalleryTag[];
};

export type GalleryData = {
  /** Assets that can render as a tile or a transition group (publicUrl present). */
  valid: (GalleryAsset & { publicUrl: string })[];
  tags: GalleryTag[];
  projects: Record<string, GalleryProject>;
  transitions: Record<string, ResolvedTransition>;
};

export type GalleryDescriptor = {
  mode: "static" | "dynamic";
  /** Hand-picked ids, in render order. Empty for a dynamic gallery. */
  assetIds: string[];
  folder: string | null;
  /** Filter tags, sorted so the cache key is stable. */
  tags: string[];
  tagDisplay: { mode: "manual" | "auto"; tags: string[] } | null;
};

/** The cacheable inputs of a section — never the whole section object, or headings would fragment the key. */
export function galleryDescriptor(section: GallerySection): GalleryDescriptor {
  const tagDisplay = section.tagDisplay;
  return {
    mode: section.mode,
    assetIds: section.mode === "static" ? [...section.assetIds] : [],
    folder: section.mode === "dynamic" ? (section.filters.folder ?? null) : null,
    tags: section.mode === "dynamic" ? [...(section.filters.tags ?? [])].sort() : [],
    tagDisplay:
      tagDisplay?.enabled
        ? { mode: tagDisplay.mode, tags: [...(tagDisplay.tags ?? [])].sort() }
        : null,
  };
}

const ASSET_SELECT = {
  id: true,
  publicUrl: true,
  alt: true,
  folder: true,
  meta: true,
  width: true,
  height: true,
} as const;

async function fetchAssets(section: GalleryDescriptor): Promise<GalleryAsset[]> {
  if (section.mode === "static") {
    // Hand-picked: hidden assets still render here, exactly as the operator chose them.
    const rows = await prisma.asset.findMany({
      where: { id: { in: section.assetIds } },
      select: ASSET_SELECT,
    });
    const order = new Map(section.assetIds.map((id, i) => [id, i]));
    return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  }

  const where: Prisma.AssetWhereInput = {};
  const hasFolder = !!section.folder;
  if (hasFolder) {
    where.folder = section.folder;
  } else if (section.tags.length) {
    const taggedFolders = await prisma.folder.findMany({
      where: { tags: { hasSome: section.tags } },
      select: { slug: true },
    });
    where.folder = { in: taggedFolders.map((f) => f.slug) };
  }

  // Hidden assets are excluded from every dynamic membership — a hidden "before" shot is a member of a
  // transition group, not a tile of its own.
  where.hidden = false;

  // Dynamic membership comes from a folder or a tag, so videos land in the result — and every tile is
  // rendered with next/image, which cannot show one. Filter to images here; a row with no mime counts
  // as an image, mirroring `pickCover()`.
  where.OR = [{ mime: { startsWith: "image/" } }, { mime: null }];

  return prisma.asset.findMany({
    where,
    select: ASSET_SELECT,
    orderBy: hasFolder ? [{ orderIndex: "asc" }, { createdAt: "asc" }] : { createdAt: "desc" },
  });
}

async function resolveTags(
  section: GalleryDescriptor,
  assets: GalleryAsset[],
): Promise<GalleryTag[]> {
  const td = section.tagDisplay;
  if (!td) return [];

  if (td.mode === "manual" && td.tags.length) {
    return prisma.tag.findMany({
      where: { slug: { in: td.tags } },
      select: { slug: true, name: true, service: true },
      orderBy: { name: "asc" },
    });
  }

  if (td.mode === "auto") {
    // Derive folders from rendered assets
    const folderSlugs = [...new Set(assets.map((a) => a.folder).filter(Boolean))] as string[];
    if (!folderSlugs.length) return [];

    const folders = await prisma.folder.findMany({
      where: { slug: { in: folderSlugs } },
      select: { tags: true },
    });

    const tagSlugs = [...new Set(folders.flatMap((f) => f.tags))];
    if (!tagSlugs.length) return [];

    return prisma.tag.findMany({
      where: { slug: { in: tagSlugs } },
      select: { slug: true, name: true, service: true },
      orderBy: { name: "asc" },
    });
  }

  return [];
}

/**
 * Per-asset project info for the lightbox's right panel: one folder row per folder, keyed per asset, so
 * a tag-driven gallery spanning several folders shows the right panel for whichever image is open.
 *
 * Folders hidden from /projects are skipped: their detail route does not exist, so naming the project
 * and offering "See full project" would send the visitor to a 404.
 */
async function resolveProjects(assets: GalleryAsset[]): Promise<Record<string, GalleryProject>> {
  const slugs = [...new Set(assets.map((a) => a.folder).filter(Boolean))] as string[];
  if (!slugs.length) return {};

  const folders = await prisma.folder.findMany({
    where: { slug: { in: slugs }, hidden: false },
    select: { name: true, slug: true, description: true, tags: true },
  });
  const tagSlugs = [...new Set(folders.flatMap((f) => f.tags))];
  const tagRows = tagSlugs.length
    ? await prisma.tag.findMany({
        where: { slug: { in: tagSlugs } },
        select: { slug: true, name: true, service: true },
      })
    : [];

  const bySlug = new Map(folders.map((f) => [f.slug, f]));
  const byTag = new Map(tagRows.map((t) => [t.slug, t]));
  const out: Record<string, GalleryProject> = {};
  for (const a of assets) {
    const f = a.folder ? bySlug.get(a.folder) : undefined;
    if (!f) continue;
    out[a.id] = {
      name: f.name,
      slug: f.slug,
      description: f.description,
      tags: f.tags
        .map((s) => byTag.get(s))
        .filter((t): t is GalleryTag => Boolean(t))
        .map((t) => ({ slug: t.slug, name: t.name, service: t.service })),
    };
  }
  return out;
}

async function loadGallery(section: GalleryDescriptor): Promise<GalleryData> {
  const assets = await fetchAssets(section);
  const valid = assets.filter(
    (a): a is GalleryAsset & { publicUrl: string } => a.publicUrl !== null,
  );

  const [tags, transitions, projects] = await Promise.all([
    resolveTags(section, assets),
    resolveTransitions(valid),
    resolveProjects(valid),
  ]);

  return { valid, tags, projects, transitions };
}

export const getGalleryData = cache(
  unstable_cache(loadGallery, ["gallery-data"], {
    tags: ["folders", "tags"],
    revalidate: CACHE_REVALIDATE,
  }),
);
