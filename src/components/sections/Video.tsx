import type { VideoSection } from "@/types/sections";
import { getVideoMeta } from "@/lib/videos";
import VideoStage from "./VideoStage";

export default async function Video(section: VideoSection) {
  // The section stores the video's public URL; the captured poster and the renditions live on the
  // asset row's meta (the upload pipeline writes meta.variants.{720p,1080p} + meta.poster).
  const meta = section.videoUrl ? await getVideoMeta(section.videoUrl) : null;

  return (
    <section>
      <VideoStage
        heading={section.heading}
        subheading={section.subheading}
        src={section.videoUrl}
        poster={meta?.poster}
        variants={meta?.variants}
      />
    </section>
  );
}
