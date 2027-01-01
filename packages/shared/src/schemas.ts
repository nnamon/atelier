import { z } from "zod";
import { MAX_QUOTE, MAX_SELECTOR, MAX_TAG_NAME } from "./quotes.js";
import { firstChars, lastChars, shorten } from "./text.js";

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

/** What a file is when nobody says so. */
const KINDS = new Map<string, ArtifactKind>([
  [".html", "html"],
  [".htm", "html"],
  [".md", "markdown"],
  [".mdx", "markdown"],
  [".markdown", "markdown"],
  [".txt", "markdown"],
  [".tsx", "react"],
  [".jsx", "react"],
  [".svg", "svg"],
  [".mmd", "mermaid"],
  [".mermaid", "mermaid"],
]);
export const ARTIFACT_EXTENSIONS = [...KINDS.keys()];
export const kindOfFile = (path: string): ArtifactKind | undefined => KINDS.get(path.toLowerCase().match(/\.\w+$/)?.[0] ?? "");

export function normalizeFilePath(raw: string): string {
  // A Mac takes accents apart. What people type has them in one piece.
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "").trim().normalize();
  const isWrong = (part: string) => ["", ".", "..", "__proto__"].includes(part);
  if (/[\0\r\n"]|\p{Cs}/u.test(cleaned) || cleaned.split("/").some(isWrong)) {
    throw new Error(`Invalid file path: "${raw}"`);
  }
  return cleaned;
}

export const SlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,62}$/i, "Slug must be 2–63 alphanumeric/hyphen characters");

/** Something that only describes the rest. If it is too long it is cut off, so that nobody has to send the rest again. */
const shortened = (maxChars: number, text = z.string()) => text.transform((value) => shorten(value, maxChars));

export const TitleSchema = shortened(200, z.string().trim().min(1));
export const AuthorLabelSchema = shortened(80);
export const TagsSchema = z.array(shortened(40, z.string().min(1))).max(50);
export const MessageSchema = shortened(2000);
export const StatusSchema = shortened(120);

const MAX_COMMENT = 100_000;
export const WordsSchema = z.string().max(MAX_COMMENT, `Must be at most ${MAX_COMMENT.toLocaleString("en")} characters`);
export const CommentSchema = WordsSchema.min(1);
/** A slug or a name. Cut off, it would be another project. */
export const ProjectSchema = z.string().max(120);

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
  title: TitleSchema,
  /** Goes by the names of the files if left out. */
  kind: ArtifactKindSchema.optional(),
  files: ArtifactFileMapSchema.optional(),
  /** The text of the entry file. */
  content: z.string().optional(),
  entryFile: z.string().optional(),
  slug: SlugSchema.optional(),
  project: ProjectSchema.optional(),
  threadId: z.string().max(120).optional(),
  tags: TagsSchema.optional(),
  visibility: VisibilitySchema.default("private"),
  authorType: AuthorTypeSchema.default("agent"),
  authorLabel: AuthorLabelSchema.default("Agent"),
  message: MessageSchema.optional(),
  status: StatusSchema.optional(),
}).strict();
export type CreateArtifactInput = z.infer<typeof CreateArtifactInputSchema>;

export const UpdateArtifactInputSchema = z.object({
  title: TitleSchema.optional(),
  kind: ArtifactKindSchema.optional(),
  entryFile: z.string().optional(),
  project: ProjectSchema.nullable().optional(),
  starred: z.boolean().optional(),
  threadId: z.string().max(120).nullable().optional(),
  tags: TagsSchema.optional(),
  files: z.record(z.string(), z.string()).optional(),
  content: z.string().optional(),
  deleteFiles: z.array(z.string()).optional(),
  replaceAll: z.boolean().default(false),
  /** Fail with a conflict unless this is still the latest version. */
  ifVersion: z.number().int().positive().optional(),
  authorType: AuthorTypeSchema.default("agent"),
  authorLabel: AuthorLabelSchema.default("Agent"),
  message: MessageSchema.optional(),
  status: StatusSchema.optional(),
}).strict();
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
  authorLabel: AuthorLabelSchema.default("Agent"),
  message: MessageSchema.optional(),
  status: StatusSchema.optional(),
}).strict();
export type PatchArtifactInput = z.infer<typeof PatchArtifactInputSchema>;

export const SetShareInputSchema = z.object({
  visibility: VisibilitySchema,
  slug: SlugSchema.optional(),
  /** Let public viewers open older versions with `?v=N`. Off by default. */
  shareHistory: z.boolean().optional(),
});
export type SetShareInput = z.infer<typeof SetShareInputSchema>;

export const AnchorSchema = z.object({
  type: z.enum(["element", "text", "point", "general"]).default("general"),
  selector: z.string().max(MAX_SELECTOR).optional(),
  tagName: z.string().max(MAX_TAG_NAME).optional(),
  /** The words it is about, or the beginning of a long passage, and how many letters and digits all of that has. */
  quote: shortened(MAX_QUOTE).optional(),
  length: z.number().int().min(1).optional(),
  /** What stands around them, and about where in the text they are (0–1). The same words can be in a text more than once. */
  before: z.string().transform((value) => lastChars(value, 200)).optional(),
  after: z.string().transform((value) => firstChars(value, 200)).optional(),
  near: z.number().min(0).max(1).optional(),
  xPct: z.number().min(0).max(100).optional(),
  yPct: z.number().min(0).max(100).optional(),
  elXPct: z.number().min(0).max(100).optional(),
  elYPct: z.number().min(0).max(100).optional(),
  docX: z.number().min(0).optional(),
  docY: z.number().min(0).optional(),
  docWidth: z.number().positive().optional(),
  docHeight: z.number().positive().optional(),
  slideIndex: z.number().int().min(0).optional(),
  filePath: z.string().max(1000).optional(),
  line: z.number().int().min(1).optional(),
});
export type AnnotationAnchor = z.infer<typeof AnchorSchema>;

export const CreateAnnotationInputSchema = z.object({
  revisionId: z.string().optional(),
  authorType: AuthorTypeSchema.default("human"),
  authorLabel: AuthorLabelSchema.default("Human"),
  anchor: AnchorSchema.default({ type: "general" }),
  body: CommentSchema,
});
export type CreateAnnotationInput = z.infer<typeof CreateAnnotationInputSchema>;

export const ReplyAnnotationInputSchema = z.object({
  authorType: AuthorTypeSchema.default("human"),
  authorLabel: AuthorLabelSchema.default("Human"),
  body: CommentSchema,
});
export type ReplyAnnotationInput = z.infer<typeof ReplyAnnotationInputSchema>;

export const ResolveAnnotationInputSchema = z.object({
  resolved: z.boolean().default(true),
  authorType: AuthorTypeSchema.default("agent"),
  authorLabel: AuthorLabelSchema.default("Agent"),
  note: WordsSchema.optional(),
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
  /** What became of the words it is about, if they aren't simply where the anchor says. */
  quoteNote: z.string().optional(),
  body: z.string(),
  replies: z.array(AnnotationReplySchema),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
});
export type AnnotationThread = z.infer<typeof AnnotationThreadSchema>;

export const CreateFeedbackDispatchInputSchema = z.object({
  summary: WordsSchema.optional(),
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

// -------------------- Projects --------------------

export const ProjectFileSchema = z.object({
  id: z.string(),
  path: z.string(),
  mimeType: z.string(),
  byteSize: z.number().int(),
  sha256: z.string(),
  isText: z.boolean(),
  url: z.string(),
  authorLabel: z.string(),
  updatedAt: z.string(),
});
export type ProjectFile = z.infer<typeof ProjectFileSchema>;

export const ProjectSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  artifactCount: z.number().int(),
  fileCount: z.number().int(),
  openAnnotationCount: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

export const CreateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: SlugSchema.optional(),
  description: z.string().max(2000).optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInputSchema>;

export const UpdateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
});
export type UpdateProjectInput = z.infer<typeof UpdateProjectInputSchema>;

export const BacklinkSchema = z.object({
  slug: z.string(),
  title: z.string(),
  kind: ArtifactKindSchema,
});
export type Backlink = z.infer<typeof BacklinkSchema>;

export const ActivityItemSchema = z.object({
  seq: z.number().int(),
  type: z.string(),
  artifactId: z.string(),
  artifactSlug: z.string(),
  artifactTitle: z.string(),
  artifactKind: ArtifactKindSchema,
  project: z.string().nullable(),
  authorType: AuthorTypeSchema,
  authorLabel: z.string(),
  payload: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string(),
});
export type ActivityItem = z.infer<typeof ActivityItemSchema>;

export const InboxThreadSchema = AnnotationThreadSchema.extend({
  artifactSlug: z.string(),
  artifactTitle: z.string(),
  artifactKind: ArtifactKindSchema,
  project: z.string().nullable(),
});
export type InboxThread = z.infer<typeof InboxThreadSchema>;

/** A picture of an artifact for its library card, taken the last time somebody opened it in that theme. */
export const ArtifactPreviewSchema = z.object({
  theme: z.enum(["light", "dark"]),
  version: z.number().int(),
  url: z.string(),
});
export type ArtifactPreview = z.infer<typeof ArtifactPreviewSchema>;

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
  starred: z.boolean(),
  /** Set while the artifact sits in Trash; trashed artifacts are hidden everywhere else. */
  deletedAt: z.string().nullable(),
  lastAuthorType: AuthorTypeSchema.nullable(),
  lastAuthorLabel: z.string().nullable(),
  previews: z.array(ArtifactPreviewSchema),
  /** Full-text match excerpt; matched runs are wrapped in \u0001 … \u0002. Only present on searches. */
  snippet: z.string().optional(),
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
  /** Files shared by every artifact in the same project, referenced as `@project/<path>`. */
  projectFiles: z.array(ProjectFileSchema),
  /** Other artifacts that link here via `[[slug]]` or `/a/slug`. */
  backlinks: z.array(BacklinkSchema),
  shareHistory: z.boolean(),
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
