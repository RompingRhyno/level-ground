import type { Metadata } from "next";
import JumpToTop from "@/components/JumpToTop";
import RenderSections from "@/components/RenderSections";
import { getFolderCovers, getVisibleFolders } from "@/lib/folders";
import { getAllPageSlugs, getPageBySlug, getRoutablePageSlugs } from "@/lib/pages";
import { buildMetadata, pageDescription, pageOgImage, pageTitle, serviceSchemaNodes } from "@/lib/seo";
import { notFound } from "next/navigation";

/**
 * The Page row for a routable slug.
 *
 * Unknown slugs are rejected against the cached slug list before `getPageBySlug` runs, so a
 * bot-invented URL neither queries the database nor leaves a `page-<slug>` cache entry behind.
 * `generateMetadata` and the component share the check.
 */
async function loadPage(slug: string) {
  const routable = await getRoutablePageSlugs();
  if (!routable.includes(slug)) return null;
  return getPageBySlug(slug);
}

/** The first visible project's cover photo: the og:image for an index page that has no image itself. */
async function firstFolderImage(): Promise<string | null> {
  // Both reads are cached under `folders`, so a warm render costs no query.
  const folders = await getVisibleFolders();
  const first = folders[0];
  if (!first) return null;
  const covers = await getFolderCovers([first.slug]);
  return covers[first.slug] ?? null;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const page = await loadPage(slug);
  if (!page || page.type === "footer") return {};
  const ownImage = pageOgImage(page.sections);
  const isIndex = page.sections.some((s) => s.type === "collection-index");
  return buildMetadata({
    title: pageTitle(page),
    description: pageDescription(page, page.sections),
    path: `/${slug}`,
    // An index page carries no picture of its own; its first project's cover stands in.
    image: ownImage ?? (isIndex ? await firstFolderImage() : null),
  });
}

export async function generateStaticParams() {
  const slugs = await getAllPageSlugs();
  // "home" is handled by the root page.tsx, not this route
  return slugs.filter((s) => s !== "home").map((slug) => ({ slug }));
}

export const dynamicParams = true;

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const page = await loadPage(slug);

  // The footer is a Page row for the editor, not a route: it renders in the layout on every page.
  if (!page || page.type === "footer") return notFound();

  // Service sections carry their service slug as the section anchor (10 on installation, 2 on
  // maintenance), so the schema follows the anchors rather than a hand-kept list.
  const anchors = page.sections
    .map((s) => (s as { anchor?: string }).anchor)
    .filter((a): a is string => typeof a === "string" && a.length > 0);
  const serviceNodes = anchors.length ? serviceSchemaNodes(anchors, `/${slug}`) : [];

  return (
    <>
      {serviceNodes.length ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({ "@context": "https://schema.org", "@graph": serviceNodes }),
          }}
        />
      ) : null}
      <RenderSections sections={page.sections} pageSlug={slug} alternate={page.alternateSections} />
      {page.jumpToTop ? <JumpToTop /> : null}
    </>
  );
}
