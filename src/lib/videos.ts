import { unstable_cache } from "next/cache";
import { CACHE_REVALIDATE } from "./cache";
import { prisma } from "./prisma";

export type VideoMeta = { poster?: string; variants?: { "720p"?: string; "1080p"?: string } };

/**
 * The captured poster and the renditions for a video section, read off the asset row's `meta`.
 * Cached under `folders` — an asset mutation (including a re-render of the poster) busts it.
 */
export const getVideoMeta = unstable_cache(
  async (url: string): Promise<VideoMeta | null> => {
    const asset = await prisma.asset.findFirst({
      where: { publicUrl: url },
      select: { meta: true },
    });
    return (asset?.meta as VideoMeta | null) ?? null;
  },
  ["video-meta"],
  { tags: ["folders"], revalidate: CACHE_REVALIDATE },
);
