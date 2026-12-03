import { getCollectionIndexPageSlug } from "@/lib/pages";
import { getCollectionItemData } from "@/lib/collection-item-data";
import CollectionItemClient from "./CollectionItemClient";
import type { CollectionItemSection } from "@/types/sections";

type EntityContext = { entitySlug: string; source: "folders" | "tags" };

type Props = CollectionItemSection & { entityContext?: EntityContext };

export default async function CollectionItem({ layout, lightbox, source: sectionSource, entityContext }: Props) {
  if (!entityContext?.entitySlug) {
    return (
      <div
        className="py-12 text-center text-sm"
        style={{ color: "var(--color-text-muted)" }}
      >
        Collection item content loads dynamically when viewed in context.
      </div>
    );
  }

  const source = entityContext.source ?? sectionSource ?? "folders";
  // Cached: folder, tags and assets (under `folders`/`tags`); a missing folder means a hidden or
  // renamed project, which the route already 404s — keep that behaviour here.
  const data = await getCollectionItemData(entityContext.entitySlug, source);
  if (!data) return null;

  const collectionSlug = await getCollectionIndexPageSlug();

  return (
    <CollectionItemClient
      name={data.name}
      description={data.description}
      displayTags={data.displayTags}
      collectionSlug={collectionSlug}
      assets={data.assets}
      transitions={data.transitions}
      layout={layout ?? "grid"}
      lightbox={lightbox ?? true}
    />
  );
}
