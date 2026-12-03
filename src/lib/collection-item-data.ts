import { unstable_cache } from "next/cache";
import { cache } from "react";
import { CACHE_REVALIDATE } from "./cache";
import { prisma } from "./prisma";
import { resolveTransitions } from "./transition-db";
import type { ResolvedTransition } from "./transition";

/**
 * Data for a `collection-item` section — the project detail page.
 *
 * Four queries per render (folder, its tag rows, its assets, the transition members) that only change
 * when the library does. Cached under `folders` (every asset and folder mutation busts it) and `tags`;
 * the collection-index link target is resolved separately, in the component, so a page edit does not
 * throw this entry away.
 */

export type CollectionAsset = {
  id: string;
  publicUrl: string;
  alt: string | null;
  mime: string | null;
  meta: unknown;
  folder: string | null;
};

export type CollectionDisplayTag = { slug: string; name: string; service: string | null };

export type CollectionItemData = {
  name: string;
  description: string | null;
  displayTags: CollectionDisplayTag[];
  assets: CollectionAsset[];
  transitions: Record<string, ResolvedTransition>;
};

type RawAsset = {
  id: string;
  publicUrl: string | null;
  alt: string | null;
  mime: string | null;
  meta: unknown;
  folder: string | null;
};

const ASSET_SELECT = {
  id: true,
  publicUrl: true,
  alt: true,
  mime: true,
  meta: true,
  folder: true,
} as const;

async function loadCollectionItem(
  entitySlug: string,
  source: "folders" | "tags",
): Promise<CollectionItemData | null> {
  let name = entitySlug;
  let description: string | null = null;
  let folderTags: string[] = [];
  let assets: CollectionAsset[] = [];
  let tagNameBySlug: Record<string, string> = {};
  let tagServiceBySlug: Record<string, string | null> = {};

  if (source === "folders") {
    const folder = await prisma.folder.findUnique({ where: { slug: entitySlug } });
    if (!folder) return null;

    name = folder.name;
    description = folder.description ?? null;
    folderTags = Array.isArray(folder.tags) ? [...folder.tags].sort() : [];

    if (folderTags.length) {
      const tagRows = await prisma.tag.findMany({
        where: { slug: { in: folderTags } },
        select: { slug: true, name: true, service: true },
      });
      tagNameBySlug = Object.fromEntries(tagRows.map((t) => [t.slug, t.name]));
      tagServiceBySlug = Object.fromEntries(tagRows.map((t) => [t.slug, t.service]));
    }

    const rawAssets = (await prisma.asset.findMany({
      // The project detail page is a dynamic gallery: hidden assets are members of transitions, not tiles.
      where: { folder: entitySlug, publicUrl: { not: null }, hidden: false },
      orderBy: [{ orderIndex: "asc" }, { createdAt: "asc" }],
      select: ASSET_SELECT,
    })) as RawAsset[];
    assets = rawAssets.filter(
      (a: RawAsset): a is CollectionAsset => !!a.publicUrl && (!a.mime || a.mime.startsWith("image/")),
    );
  } else {
    // source="tags": find folders tagged with entitySlug, then get their assets
    const taggedFolders = await prisma.folder.findMany({
      where: { tags: { has: entitySlug } },
      select: { slug: true, name: true, description: true },
    });
    if (taggedFolders.length) {
      // show the tag's display name instead of the slug
      const tagRec = await prisma.tag.findUnique({ where: { slug: entitySlug } });
      name = tagRec ? tagRec.name : entitySlug;
      description = null;
      const folderSlugs = taggedFolders.map((f) => f.slug);
      const rawAssets = (await prisma.asset.findMany({
        where: { folder: { in: folderSlugs }, publicUrl: { not: null }, hidden: false },
        orderBy: [{ orderIndex: "asc" }, { createdAt: "asc" }],
        select: ASSET_SELECT,
      })) as RawAsset[];
      assets = rawAssets.filter(
        (a: RawAsset): a is CollectionAsset => !!a.publicUrl && (!a.mime || a.mime.startsWith("image/")),
      );
    }
  }

  const displayTags = folderTags
    .filter((t) => t !== "before" && t !== "after")
    .map((s) => ({ slug: s, name: tagNameBySlug[s] ?? s, service: tagServiceBySlug[s] ?? null }));

  const transitions = await resolveTransitions(assets);

  return { name, description, displayTags, assets, transitions };
}

export const getCollectionItemData = cache(
  unstable_cache(loadCollectionItem, ["collection-item-data"], {
    tags: ["folders", "tags"],
    revalidate: CACHE_REVALIDATE,
  }),
);
