import Image from "next/image";
import SectionHeader from "@/components/sections/SectionHeader";
import Link from "next/link";
import type { GallerySection } from "@/types/sections";
import { getLayoutCells, getCellSizes } from "@/lib/gallery-layout";
import { galleryDescriptor, getGalleryData, type GalleryTag } from "@/lib/gallery-data";
import { getCollectionIndexPageSlug } from "@/lib/pages";
import TransitionTile from "./TransitionTile";
import GalleryClient from "./GalleryClient";

function TagPills({ tags, collectionSlug }: { tags: GalleryTag[]; collectionSlug: string | null }) {
  if (!tags.length) return null;
  return (
    <div className="w-full px-4 md:px-8 mb-6 flex flex-wrap gap-2">
      {tags.map((tag) =>
        collectionSlug ? (
          <Link
            key={tag.slug}
            href={`/${collectionSlug}?tag=${encodeURIComponent(tag.slug)}`}
            className="text-sm px-3 py-1 rounded-full border border-(--tag-border-color) bg-(--btn-primary-bg) text-(--btn-primary-text) hover:bg-(--btn-select) hover:text-(--btn-select-text)"
          >
            {tag.name}
          </Link>
        ) : (
          <span key={tag.slug} className="text-sm px-3 py-1 rounded-full border border-(--tag-border-color) bg-(--btn-primary-bg) text-(--btn-primary-text)">
            {tag.name}
          </span>
        )
      )}
    </div>
  );
}

export default async function Gallery(section: GallerySection) {
  // One cached entry per gallery configuration: assets, tag rows, lightbox project info and every
  // transition group's members. A warm render executes no query; `folders`/`tags` invalidation is
  // what replaces it (every asset mutation busts `folders`).
  const { valid, tags, projects, transitions } = await getGalleryData(galleryDescriptor(section));
  const collectionSlug = section.tagDisplay?.enabled ? await getCollectionIndexPageSlug() : null;

  const layout = section.layout ?? "grid";

  if (section.lightbox) {
    return (
      <section id={section.anchor || undefined} className="scroll-mt-[80px]">
        <SectionHeader heading={section.heading} body={section.body} />
        <TagPills tags={tags} collectionSlug={collectionSlug} />
        <GalleryClient
          assets={valid}
          transitions={transitions}
          projects={projects}
          layoutMode={layout === "bento" ? "bento" : "grid"}
          seeMore={section.seeMoreEnabled ? { text: section.seeMoreText, cutoff: section.seeMoreCutoff } : null}
        />
      </section>
    );
  }

  if (layout === "masonry") {
    // Masonry keeps its rounded corners throughout: which column an item lands in is decided by the
    // browser's column balancing, so an item cannot know whether it sits on the screen edge. A group
    // there uses its first member's aspect (the row carries those dimensions).
    return (
      <section id={section.anchor || undefined} className="scroll-mt-[80px]">
        <SectionHeader heading={section.heading} body={section.body} />
        <TagPills tags={tags} collectionSlug={collectionSlug} />
        <div className="w-full columns-1 sm:columns-2 md:columns-3 gap-1.5 px-6">
          {valid.map((asset) => {
            const group = transitions[asset.id];
            return (
              <div key={asset.id} className="break-inside-avoid mb-1.5 rounded-2xl overflow-hidden">
                {group ? (
                  <div
                    className="relative w-full"
                    style={{ aspectRatio: `${asset.width ?? 16} / ${asset.height ?? 9}` }}
                  >
                    <TransitionTile
                      members={group.members}
                      transition={group.transition}
                      sizes="(min-width:1024px) 33vw, (min-width:640px) 50vw, 100vw"
                      quality={90}
                    />
                  </div>
                ) : (
                  <Image
                    src={asset.publicUrl}
                    alt={asset.alt ?? ""}
                    width={800}
                    height={600}
                    sizes="(min-width:1024px) 33vw, (min-width:640px) 50vw, 100vw"
                    quality={90}
                    className="w-full h-auto object-cover"
                    loading="lazy"
                  />
                )}
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  // "bento" and "grid" both use the smart layout engine
  const cells = getLayoutCells(valid.length, layout === "bento" ? "bento" : "grid");

  return (
    <section id={section.anchor || undefined} className="scroll-mt-[80px]">
      <SectionHeader heading={section.heading} body={section.body} />
      <TagPills tags={tags} collectionSlug={collectionSlug} />

      {/* Mobile: simple 1–2 col responsive grid. Inset 24px each side to match the collection index's card
          grid, so every tile carries the same corner radius — no tile touches the screen edge any more. */}
      <div className="md:hidden grid grid-cols-1 sm:grid-cols-2 gap-1.5 px-6">
        {valid.map((asset) => {
          const group = transitions[asset.id];
          return (
            <div key={asset.id} className="relative aspect-video w-full overflow-hidden rounded-2xl">
              {group ? (
                <TransitionTile
                  members={group.members}
                  transition={group.transition}
                  sizes="(min-width:640px) 50vw, 100vw"
                  quality={90}
                  showPills={false}
                />
              ) : (
                <Image
                  src={asset.publicUrl}
                  alt={asset.alt ?? ""}
                  fill
                  sizes="(min-width:640px) 50vw, 100vw"
                  quality={90}
                  className="object-cover"
                  loading="lazy"
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Desktop: bento/grid layout engine. The engine places cells on a SIX-column grid (1–6, `span 2`
          per tile, `span 6` for a hero); rendering it in three columns leaves columns 4–6 as implicit auto
          tracks, which collapse to a 0px column and a stray wide one — one tile per triple row comes out
          ~140px wide. GalleryClient (the lightbox path) already declares six. One quality tier for every
          cell (q90): a photo that also opens in the lightbox must not be cached twice, and tile size is
          carried by `sizes`, not by quality. Inset 24px each side like the mobile grid, so corners are
          uniform. */}
      <div className="hidden md:grid md:grid-cols-6 gap-1.5 px-6">
        {cells.map((cell) => {
          const asset = valid[cell.assetIndex];
          const group = transitions[asset.id];
          return (
            <div
              key={asset.id}
              style={{
                gridColumn: `${cell.colStart} / span ${cell.colSpan}`,
                gridRow: `${cell.rowStart} / span ${cell.rowSpan}`,
              }}
              className={`relative rounded-2xl overflow-hidden${
                cell.cellType !== "bento-large" ? " aspect-video" : ""
              }`}
            >
              {group ? (
                <TransitionTile
                  members={group.members}
                  transition={group.transition}
                  sizes={getCellSizes(cell.cellType, cell.colSpan)}
                  quality={90}
                />
              ) : (
                <Image
                  src={asset.publicUrl}
                  alt={asset.alt ?? ""}
                  fill
                  sizes={getCellSizes(cell.cellType, cell.colSpan)}
                  quality={90}
                  className="object-cover"
                  loading="lazy"
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
