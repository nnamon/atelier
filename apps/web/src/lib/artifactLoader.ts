import { lookUp } from "@atelier/shared";
import { api, type ArtifactBundle } from "./api.js";

/** An address has to stay short enough for the server and whatever is in front of it. */
const MAX_TAGS = 400;

/** Loads an artifact, again and again. A text that is still the same is not sent a second time. */
export function artifactLoader(idOrSlug: string): () => Promise<ArtifactBundle> {
  let texts = new Map<string, string>();
  return async () => {
    const { artifact, annotations, fileTags } = await api.getArtifact(idOrSlug, { have: [...texts.keys()].slice(0, MAX_TAGS) });
    const files: Record<string, string> = {};
    const received = new Map<string, string>();
    for (const [path, tag] of Object.entries(fileTags)) {
      files[path] = lookUp(artifact.files, path) ?? texts.get(tag)!;
      received.set(tag, files[path]);
    }
    texts = received;
    return { artifact: { ...artifact, files }, annotations };
  };
}
