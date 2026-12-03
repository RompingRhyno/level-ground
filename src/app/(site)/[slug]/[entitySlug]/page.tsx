import type { Metadata } from "next";
import { notFound } from "next/navigation";
import JumpToTop from "@/components/JumpToTop";
import RenderSections from "@/components/RenderSections";
import {
  getCollectionRouteBases,
  getCollectionRouteConfig,
  getPageBySlug,
  getAllCollectionRoutes,
} from "@/lib/pages";
import { getFolderBySlug } from "@/lib/folders";
import { getCollectionItemData } from "@/lib/collection-item-data";
import { buildMetadata, projectDescription, projectSchemaNode, projectTitle } from "@/lib/seo";

type Props = { params: Promise<{ slug: string; entitySlug: string }> };

/**
 * The collection-index config for a route base, after checking that base exists.
 *
 * Rejecting an unknown first segment here keeps `/anything/whatever` from rendering a page and from
 * leaving a `collection-route-<segment>` cache entry for every path a scanner invents.
 */
async function loadRouteConfig(slug: string) {
  const bases = await getCollectionRouteBases();
  if (!bases.some((b) => b.routeBase === slug)) return null;
  return getCollectionRouteConfig(slug);
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug, entitySlug } = await params;
  const routeConfig = await loadRouteConfig(slug);
  if (!routeConfig || routeConfig.source !== "folders") return {};

  const folder = await getFolderBySlug(entitySlug);
  if (!folder || folder.hidden) return {};

  // The same cached read the page renders from — no separate queries for the cover names or the
  // og:image, which are that entry's display tags and its first asset.
  const data = await getCollectionItemData(entitySlug, "folders");
  if (!data) return {};

  const coverNames = data.displayTags.map((t) => t.name);

  return buildMetadata({
    title: projectTitle(data.name),
    description: projectDescription(data.name, data.description, coverNames),
    path: `/${slug}/${entitySlug}`,
    image: data.assets[0]?.publicUrl ?? null,
  });
}

export async function generateStaticParams() {
  return getAllCollectionRoutes().then((routes) =>
    routes.map(({ path: [slug, entitySlug] }) => ({ slug, entitySlug }))
  );
}

export const dynamicParams = true;

export default async function CollectionItemPage({ params }: Props) {
  const { slug, entitySlug } = await params;

  const routeConfig = await loadRouteConfig(slug);
  if (!routeConfig) return notFound();

  // Folders removed from /projects (hidden) — and renamed slugs — resolve to the 404 page
  // rather than rendering a page that the index no longer links to.
  let projectNode: Record<string, unknown> | null = null;
  if (routeConfig.source === "folders") {
    const folder = await getFolderBySlug(entitySlug);
    if (!folder || folder.hidden) return notFound();

    // The project's CreativeWork: its own copy, its cover photo, and the covers (tag names) it
    // demonstrates — the same data its title/description/og:image are built from.
    const data = await getCollectionItemData(entitySlug, "folders");
    if (!data) return notFound();

    const coverNames = data.displayTags.map((t) => t.name);

    projectNode = projectSchemaNode({
      entityPath: `/${slug}/${entitySlug}`,
      name: data.name,
      description: projectDescription(data.name, data.description, coverNames),
      image: data.assets[0]?.publicUrl ?? null,
      coverNames,
    });
  }

  const templatePage = await getPageBySlug(routeConfig.detailTemplateSlug);
  if (!templatePage) return notFound();

  return (
    <>
      {projectNode ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({ "@context": "https://schema.org", ...projectNode }),
          }}
        />
      ) : null}
      <RenderSections
        sections={templatePage.sections}
        pageSlug={templatePage.slug}
        entityContext={{ entitySlug, source: routeConfig.source }}
        alternate={templatePage.alternateSections}
      />
      {templatePage.jumpToTop ? <JumpToTop /> : null}
    </>
  );
}
