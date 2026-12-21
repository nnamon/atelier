import { z } from "zod";

export const ArtifactKindSchema = z.enum([
  "html",
  "react",
  "markdown",
  "svg",
  "mermaid",
  "deck",
  "3d",
]);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

export const VisibilitySchema = z.enum(["private", "unlisted", "public"]);
export type Visibility = z.infer<typeof VisibilitySchema>;

export const AuthorTypeSchema = z.enum(["agent", "human"]);
export type AuthorType = z.infer<typeof AuthorTypeSchema>;

export const DEFAULT_ENTRY_FILE: Record<ArtifactKind, string> = {
  html: "index.html",
  react: "App.tsx",
  markdown: "index.md",
  svg: "index.svg",
  mermaid: "index.mmd",
  deck: "slides.md",
  "3d": "Scene.tsx",
};

export function normalizeFilePath(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!cleaned || /[\0\r\n"']/.test(cleaned)) {
    throw new Error(`Invalid file path: "${raw}"`);
  }
  const parts = cleaned.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new Error(`Invalid file path: "${raw}"`);
  }
  return cleaned;
}

export const SlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,62}$/i, "Slug must be 2–63 alphanumeric/hyphen characters");

export const ArtifactFileMapSchema = z
  .record(z.string(), z.string())
  .refine((map) => Object.keys(map).length > 0, {
    message: "At least one file is required",
  })
  .transform((map) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(map)) {
      out[normalizeFilePath(k)] = v;
    }
    return out;
  });

export const CreateArtifactInputSchema = z.object({
  title: z.string().min(1).max(200),
  kind: ArtifactKindSchema.default("html"),
  files: ArtifactFileMapSchema.optional(),
  content: z.string().optional(),
  entryFile: z.string().optional(),
  slug: SlugSchema.optional(),
  project: z.string().max(120).optional(),
  threadId: z.string().max(120).optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  visibility: VisibilitySchema.default("private"),
  authorType: AuthorTypeSchema.default("agent"),
  authorLabel: z.string().max(80).default("Agent"),
  message: z.string().max(240).optional(),
  status: z.string().max(120).optional(),
});
export type CreateArtifactInput = z.infer<typeof CreateArtifactInputSchema>;

export const UpdateArtifactInputSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  kind: ArtifactKindSchema.optional(),
  entryFile: z.string().optional(),
  project: z.string().max(120).nullable().optional(),
  threadId: z.string().max(120).nullable().optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  files: z.record(z.string(), z.string()).optional(),
  content: z.string().optional(),
  deleteFiles: z.array(z.string()).optional(),
  replaceAll: z.boolean().default(false),
  authorType: AuthorTypeSchema.default("agent"),
  authorLabel: z.string().max(80).default("Agent"),
  message: z.string().max(240).optional(),
  status: z.string().max(120).optional(),
});
export type UpdateArtifactInput = z.infer<typeof UpdateArtifactInputSchema>;

export const PatchEditSchema = z.object({
  oldStr: z.string(),
  newStr: z.string(),
  replaceAll: z.boolean().default(false),
});

export const PatchArtifactInputSchema = z.object({
  filePath: z.string().optional(),
  edits: z.array(PatchEditSchema).min(1),
  authorType: AuthorTypeSchema.default("agent"),
  authorLabel: z.string().max(80).default("Agent"),
  message: z.string().max(240).optional(),
  status: z.string().max(120).optional(),
});
export type PatchArtifactInput = z.infer<typeof PatchArtifactInputSchema>;

export const SetShareInputSchema = z.object({
  visibility: VisibilitySchema,
  slug: SlugSchema.optional(),
});
export type SetShareInput = z.infer<typeof SetShareInputSchema>;

export const AnchorSchema = z.object({
  type: z.enum(["element", "text", "point", "general"]).default("general"),
  selector: z.string().max(500).optional(),
  tagName: z.string().max(60).optional(),
  quote: z.string().max(500).optional(),
  xPct: z.number().min(0).max(100).optional(),
  yPct: z.number().min(0).max(100).optional(),
  elXPct: z.number().min(0).max(100).optional(),
  elYPct: z.number().min(0).max(100).optional(),
  docX: z.number().min(0).optional(),
  docY: z.number().min(0).optional(),
  docWidth: z.number().positive().optional(),
  docHeight: z.number().positive().optional(),
  slideIndex: z.number().int().min(0).optional(),
  filePath: z.string().max(200).optional(),
  line: z.number().int().min(1).optional(),
});
export type AnnotationAnchor = z.infer<typeof AnchorSchema>;

export const CreateAnnotationInputSchema = z.object({
  revisionId: z.string().optional(),
  authorType: AuthorTypeSchema.default("human"),
  authorLabel: z.string().max(80).default("Human"),
  anchor: AnchorSchema.default({ type: "general" }),
  body: z.string().min(1).max(4000),
});
export type CreateAnnotationInput = z.infer<typeof CreateAnnotationInputSchema>;

export const ReplyAnnotationInputSchema = z.object({
  authorType: AuthorTypeSchema.default("human"),
  authorLabel: z.string().max(80).default("Human"),
  body: z.string().min(1).max(4000),
});
export type ReplyAnnotationInput = z.infer<typeof ReplyAnnotationInputSchema>;

export const ResolveAnnotationInputSchema = z.object({
  resolved: z.boolean().default(true),
  authorType: AuthorTypeSchema.default("agent"),
  authorLabel: z.string().max(80).default("Agent"),
  note: z.string().max(2000).optional(),
});
export type ResolveAnnotationInput = z.infer<typeof ResolveAnnotationInputSchema>;

export const AnnotationReplySchema = z.object({
  id: z.string(),
  annotationId: z.string(),
  authorType: AuthorTypeSchema,
  authorLabel: z.string(),
  body: z.string(),
  createdAt: z.string(),
});
export type AnnotationReply = z.infer<typeof AnnotationReplySchema>;

export const AnnotationThreadSchema = z.object({
  id: z.string(),
  artifactId: z.string(),
  revisionId: z.string().nullable(),
  authorType: AuthorTypeSchema,
  authorLabel: z.string(),
  status: z.enum(["open", "resolved"]),
  anchor: AnchorSchema,
  body: z.string(),
  replies: z.array(AnnotationReplySchema),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type AnnotationThread = z.infer<typeof AnnotationThreadSchema>;

export const CreateFeedbackDispatchInputSchema = z.object({
  summary: z.string().max(2000).optional(),
  threadId: z.string().max(120).optional(),
  includeDiff: z.boolean().default(true),
  annotationIds: z.array(z.string()).optional(),
});
export type CreateFeedbackDispatchInput = z.infer<typeof CreateFeedbackDispatchInputSchema>;

export const FeedbackDispatchSchema = z.object({
  id: z.string(),
  artifactId: z.string(),
  revisionId: z.string().nullable(),
  threadId: z.string().nullable(),
  summary: z.string().nullable(),
  payloadMarkdown: z.string(),
  annotationIds: z.array(z.string()),
  status: z.enum(["pending", "delivered", "acknowledged"]),
  createdAt: z.string(),
  deliveredAt: z.string().nullable(),
});
export type FeedbackDispatch = z.infer<typeof FeedbackDispatchSchema>;

export const RevisionSummarySchema = z.object({
  id: z.string(),
  artifactId: z.string(),
  version: z.number().int(),
  parentRevisionId: z.string().nullable(),
  authorType: AuthorTypeSchema,
  authorLabel: z.string(),
  message: z.string().nullable(),
  filePaths: z.array(z.string()),
  createdAt: z.string(),
});
export type RevisionSummary = z.infer<typeof RevisionSummarySchema>;

export const AssetSchema = z.object({
  id: z.string(),
  artifactId: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int(),
  sha256: z.string(),
  url: z.string(),
  createdAt: z.string(),
});
export type AssetItem = z.infer<typeof AssetSchema>;

export const KvEntrySchema = z.object({
  key: z.string(),
  value: z.unknown(),
  updatedAt: z.string(),
});
export type KvEntry = z.infer<typeof KvEntrySchema>;

export const ArtifactSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  kind: ArtifactKindSchema,
  entryFile: z.string(),
  project: z.string().nullable(),
  threadId: z.string().nullable(),
  tags: z.array(z.string()),
  visibility: VisibilitySchema,
  latestVersion: z.number().int(),
  openAnnotationCount: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ArtifactSummary = z.infer<typeof ArtifactSummarySchema>;

export const ArtifactDetailSchema = ArtifactSummarySchema.extend({
  latestRevisionId: z.string(),
  viewingVersion: z.number().int().optional(),
  files: z.record(z.string(), z.string()),
  revisions: z.array(RevisionSummarySchema),
  assets: z.array(AssetSchema),
});
export type ArtifactDetail = z.infer<typeof ArtifactDetailSchema>;

export const PresenceActorSchema = z.object({
  actorId: z.string(),
  actorType: AuthorTypeSchema,
  label: z.string(),
  color: z.string(),
  activeView: z.enum(["canvas", "split", "code", "review", "preview", "source"]).default("canvas"),
  activeFile: z.string().optional(),
  activeLine: z.number().int().min(1).optional(),
  activeSection: z.string().max(120).optional(),
  slideIndex: z.number().int().min(0).optional(),
  pointerPct: z.object({ x: z.number(), y: z.number() }).optional(),
  awarenessClientId: z.number().int().optional(),
  status: z.string().optional(),
  updatedAt: z.number(),
});
export type PresenceActor = z.infer<typeof PresenceActorSchema>;
