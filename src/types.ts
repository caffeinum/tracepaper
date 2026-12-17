import { z } from "zod";
import { COMMENT_ID_RE, FRAME_ID_RE } from "./ids.ts";

export const DEFAULT_FRAME_WIDTH = 1280;
export const DEFAULT_FRAME_HEIGHT = 900;

/**
 * Size ceilings. Unbounded html filled the db (100MB push → 147MB on disk) and an unbounded
 * comment came back through get_comments verbatim, which is an agent's whole context window.
 */
export const MAX_HTML_BYTES = 5_000_000;
export const MAX_COMMENT_CHARS = 16_000;

// ---------- data model ----------

export const AuthorSchema = z.enum(["human", "agent"]);
export type Author = z.infer<typeof AuthorSchema>;

/**
 * A frame is one of three kinds, discriminated by `kind`:
 *  - "html"    — an iframe frame (the original): `html` is the document, `width`/`height` the box.
 *  - "text"    — a title/label block: `name` is the text, `fontSize` its world-px size, `html` is "",
 *                `width`/`height` are the text's rough bounds (used only for auto-placement).
 *  - "section" — a named outlined region grouping a cluster: `name` is the label, `html` is "",
 *                `width`/`height` the box. Grouping is by position, not ownership.
 */
export const FrameKindSchema = z.enum(["html", "text", "section"]);
export type FrameKind = z.infer<typeof FrameKindSchema>;

export const FrameSchema = z.object({
  id: z.string().regex(FRAME_ID_RE),
  name: z.string(),
  html: z.string(),
  width: z.number(),
  height: z.number(),
  x: z.number(),
  y: z.number(),
  version: z.number().int(),
  /** The repo / canvas this frame belongs to. */
  repo: z.string(),
  /** Who wrote the frame — the writing connection's own repo. Null on pre-repo frames. */
  createdBy: z.string().nullable(),
  /** Discriminator: "html" (iframe), "text" (title block) or "section" (outlined region). */
  kind: FrameKindSchema,
  /** World-px font size; only meaningful for kind "text", null otherwise. */
  fontSize: z.number().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Frame = z.infer<typeof FrameSchema>;

export const FrameSummarySchema = FrameSchema.omit({ html: true }).extend({
  commentCount: z.number().int(),
  unresolvedCount: z.number().int(),
});
export type FrameSummary = z.infer<typeof FrameSummarySchema>;

export const CommentSchema = z.object({
  id: z.string().regex(COMMENT_ID_RE),
  frameId: z.string().regex(FRAME_ID_RE),
  x: z.number(),
  y: z.number(),
  text: z.string(),
  author: AuthorSchema,
  parentId: z.string().regex(COMMENT_ID_RE).nullable(),
  resolved: z.boolean(),
  frameVersion: z.number().int(),
  createdAt: z.string(),
});
export type Comment = z.infer<typeof CommentSchema>;

// ---------- store inputs ----------

export const htmlField = z
  .string()
  .min(1, "html must not be empty — push the document you want the human to look at")
  .max(MAX_HTML_BYTES, `html must be at most ${MAX_HTML_BYTES} bytes`);

export const CreateFrameInputSchema = z
  .object({
    // Empty for kind "text"/"section" (they carry no document); required non-empty for "html"
    // via the refine below. push_html enforces non-empty separately through pushHtmlShape.
    html: z.string().max(MAX_HTML_BYTES, `html must be at most ${MAX_HTML_BYTES} bytes`).default(""),
    name: z.string().min(1).optional(),
    width: z.number().positive().default(DEFAULT_FRAME_WIDTH),
    height: z.number().positive().default(DEFAULT_FRAME_HEIGHT),
    x: z.number().optional(),
    y: z.number().optional(),
    /** Which repo / canvas the frame lands on. The MCP layer always resolves and passes this. */
    repo: z.string().min(1).default("default"),
    /** The writing connection's own repo, recorded even on a cross-repo write. */
    createdBy: z.string().min(1).optional(),
    /** The frame kind. Defaults to the original iframe frame. */
    kind: FrameKindSchema.default("html"),
    /** World-px font size for kind "text". */
    fontSize: z.number().positive().optional(),
  })
  .refine((input) => input.kind !== "html" || input.html.length > 0, {
    message: "html must not be empty — push the document you want the human to look at",
    path: ["html"],
  });
export type CreateFrameInput = z.input<typeof CreateFrameInputSchema>;

export const CreateCommentInputSchema = z.object({
  frameId: z.string(),
  x: z.number(),
  y: z.number(),
  text: z.string().min(1).max(MAX_COMMENT_CHARS),
  parentId: z.string().nullable().optional(),
  author: AuthorSchema.default("human"),
});
export type CreateCommentInput = z.input<typeof CreateCommentInputSchema>;

export const UpdateCommentPatchSchema = z.object({
  resolved: z.boolean().optional(),
  text: z.string().min(1).optional(),
});
export type UpdateCommentPatch = z.infer<typeof UpdateCommentPatchSchema>;

export const CommentFilterSchema = z.object({
  frameId: z.string().optional(),
  since: z.string().optional(),
  includeResolved: z.boolean().optional(),
  author: AuthorSchema.optional(),
  /** Scope to comments whose frame is in this repo (joined against frames.repo). */
  repo: z.string().optional(),
});
export type CommentFilter = z.infer<typeof CommentFilterSchema>;

// ---------- MCP tool inputs ----------
// Raw shapes are what `McpServer.registerTool({ inputSchema })` wants.

export const pushHtmlShape = {
  html: htmlField.describe("Full HTML document or fragment, served verbatim."),
  name: z.string().min(1).optional().describe("Human label shown above the frame."),
  frameId: z.string().optional().describe("Existing frame to replace in place. Omit to create a new frame."),
  width: z.number().positive().optional().describe(`Frame width in css px (default ${DEFAULT_FRAME_WIDTH}). Resizes the frame when passed with frameId.`),
  height: z.number().positive().optional().describe(`Frame height in css px (default ${DEFAULT_FRAME_HEIGHT}). Resizes the frame when passed with frameId.`),
  x: z.number().optional().describe("Canvas position in world px. Omit to auto-place. Use it to group related frames: a variant belongs beside its original, a new topic starts a new row."),
  y: z.number().optional().describe("Canvas position in world px. Frames on the same y read as one row; step y down by the row's height plus ~120 to start a new row."),
  repo: z.string().min(1).optional().describe("Which repo/canvas to draw on. Defaults to this connection's repo (git remote / TRACEPAPER_REPO / folder). Pass it to draw on another canvas; find canvas names with list_canvases."),
};
export const PushHtmlInputSchema = z.object(pushHtmlShape);
export type PushHtmlInput = z.infer<typeof PushHtmlInputSchema>;

export const addTextShape = {
  text: z.string().min(1).describe("The heading/label text drawn straight on the canvas."),
  x: z.number().optional().describe("Canvas position in world px. Omit to auto-place. Place it just above a cluster of frames to title them."),
  y: z.number().optional().describe("Canvas position in world px. Omit to auto-place."),
  size: z.number().positive().optional().describe("Font size in world px (default 32). It scales with zoom like the frames."),
  repo: z.string().min(1).optional().describe("Which repo/canvas to draw on. Defaults to this connection's repo."),
};
export const AddTextInputSchema = z.object(addTextShape);
export type AddTextInput = z.infer<typeof AddTextInputSchema>;

export const addSectionShape = {
  name: z.string().min(1).describe("The section label, shown at the region's top-left."),
  x: z.number().describe("Top-left corner in world px."),
  y: z.number().describe("Top-left corner in world px."),
  width: z.number().positive().describe("Region width in world px — size it to enclose the cluster of frames."),
  height: z.number().positive().describe("Region height in world px."),
  repo: z.string().min(1).optional().describe("Which repo/canvas to draw on. Defaults to this connection's repo."),
};
export const AddSectionInputSchema = z.object(addSectionShape);
export type AddSectionInput = z.infer<typeof AddSectionInputSchema>;

export const getCommentsShape = {
  frameId: z.string().optional(),
  since: z.string().optional().describe("ISO timestamp or comment id; returns everything strictly after it."),
  includeResolved: z.boolean().default(false),
  author: AuthorSchema.optional(),
  repo: z.string().min(1).optional().describe("Which repo/canvas to read feedback from. Defaults to this connection's repo."),
};
export const GetCommentsInputSchema = z.object(getCommentsShape);
export type GetCommentsInput = z.infer<typeof GetCommentsInputSchema>;

export const getCommentShape = {
  commentId: z
    .string()
    .describe(
      "The comment id the human copied (cmt_…). A pasted line `comment cmt_… frame frm_…` is this id. Reads that one comment, resolved or not. Do not list first.",
    ),
};
export const GetCommentInputSchema = z.object(getCommentShape);
export type GetCommentInput = z.infer<typeof GetCommentInputSchema>;

export const listFramesShape = {
  repo: z.string().min(1).optional().describe(`Which repo/canvas to list. Defaults to this connection's repo; pass "*" for every canvas.`),
};
export const ListFramesInputSchema = z.object(listFramesShape);
export type ListFramesInput = z.infer<typeof ListFramesInputSchema>;

export const listCanvasesShape = {};
export const ListCanvasesInputSchema = z.object(listCanvasesShape);
export type ListCanvasesInput = z.infer<typeof ListCanvasesInputSchema>;

export const resolveCommentShape = {
  commentId: z.string(),
  note: z.string().min(1).optional().describe("Posted as an agent reply so the human sees what was done."),
};
export const ResolveCommentInputSchema = z.object(resolveCommentShape);
export type ResolveCommentInput = z.infer<typeof ResolveCommentInputSchema>;

export const replyToCommentShape = {
  commentId: z.string(),
  text: z.string().min(1),
};
export const ReplyToCommentInputSchema = z.object(replyToCommentShape);
export type ReplyToCommentInput = z.infer<typeof ReplyToCommentInputSchema>;

export const getFrameShape = {
  frameId: z.string(),
  version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Version to read. Omit for the live frame. A version that was never snapshotted throws."),
};
export const GetFrameInputSchema = z.object(getFrameShape);
export type GetFrameInput = z.infer<typeof GetFrameInputSchema>;

export const shareFrameShape = {
  frameId: z
    .string()
    .describe("Frame to publish as a static page. Its current HTML is snapshotted; later edits are not on that URL until you share again."),
};
export const ShareFrameInputSchema = z.object(shareFrameShape);
export type ShareFrameInput = z.infer<typeof ShareFrameInputSchema>;

export const deleteFrameShape = {
  frameId: z.string(),
};

export const tidyCanvasShape = {
  frameIds: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Only repack these frames. Other frames on the canvas stay where they are and count as obstacles. Omit to repack the whole canvas.",
    ),
  yMin: z
    .number()
    .optional()
    .describe("With yMax, only frames whose current y is in [yMin, yMax] are repacked. Pass both or neither."),
  yMax: z
    .number()
    .optional()
    .describe("See yMin. Frames with y outside this range are left alone."),
};
export const DeleteFrameInputSchema = z.object(deleteFrameShape);
export type DeleteFrameInput = z.infer<typeof DeleteFrameInputSchema>;

export const moveFrameShape = {
  frameId: z.string().describe("Frame to reposition."),
  x: z.number().describe("New canvas x position in world px."),
  y: z.number().describe("New canvas y position in world px."),
};
export const MoveFrameInputSchema = z.object(moveFrameShape);
export type MoveFrameInput = z.infer<typeof MoveFrameInputSchema>;

// ---------- MCP tool results ----------

export const PushHtmlResultSchema = z.object({
  frameId: z.string(),
  name: z.string(),
  version: z.number().int(),
  url: z.string(),
  canvasUrl: z.string(),
});
export type PushHtmlResult = z.infer<typeof PushHtmlResultSchema>;

/** add_text / add_section both return the created frame plus the canvas URL to hand the human. */
export const AddTextResultSchema = FrameSchema.extend({ canvasUrl: z.string() });
export type AddTextResult = z.infer<typeof AddTextResultSchema>;

export const AddSectionResultSchema = FrameSchema.extend({ canvasUrl: z.string() });
export type AddSectionResult = z.infer<typeof AddSectionResultSchema>;

export const GetFrameResultSchema = FrameSchema.extend({
  url: z.string(),
  canvasUrl: z.string(),
});
export type GetFrameResult = z.infer<typeof GetFrameResultSchema>;

export const GetCommentsResultSchema = z.object({
  comments: z.array(CommentSchema),
  cursor: z.string().nullable(),
  /** Frames the returned comments sit on, so a coordinate and a staleness check need no second call. */
  frames: z.array(FrameSummarySchema.pick({ id: true, name: true, width: true, height: true, version: true })),
});
export type GetCommentsResult = z.infer<typeof GetCommentsResultSchema>;

export const GetCommentResultSchema = z.object({
  comment: CommentSchema,
  frame: FrameSummarySchema.pick({
    id: true,
    name: true,
    width: true,
    height: true,
    version: true,
    repo: true,
  }),
});
export type GetCommentResult = z.infer<typeof GetCommentResultSchema>;

export const ListFramesResultSchema = z.object({
  frames: z.array(FrameSummarySchema),
  canvasUrl: z.string(),
});
export type ListFramesResult = z.infer<typeof ListFramesResultSchema>;

export const RepoSummarySchema = z.object({
  repo: z.string(),
  frameCount: z.number().int(),
  updatedAt: z.string().nullable(),
});
export type RepoSummary = z.infer<typeof RepoSummarySchema>;

export const ListCanvasesResultSchema = z.object({
  canvases: z.array(RepoSummarySchema),
  canvasUrl: z.string(),
});
export type ListCanvasesResult = z.infer<typeof ListCanvasesResultSchema>;

// ---------- HTTP request bodies ----------

/**
 * POST /api/frames — push_html's shape plus createdBy. The HTTP layer has no per-connection
 * identity, so repo/createdBy come from the body (the CLI maps --repo here); repo defaults to
 * 'default' at the store when absent.
 */
export const CreateOrUpdateFrameBodySchema = PushHtmlInputSchema.extend({
  createdBy: z.string().min(1).optional(),
  /** kind/fontSize let the HTTP layer create text/section frames too; defaults to the iframe frame. */
  kind: FrameKindSchema.default("html"),
  fontSize: z.number().positive().optional(),
});
export type CreateOrUpdateFrameBody = z.infer<typeof CreateOrUpdateFrameBodySchema>;

/**
 * POST /api/comments — the browser's route, so `author` is NOT accepted here. It is always
 * "human". Agent-authored comments come from the MCP tools, which are the only caller that can
 * legitimately claim authorship; letting a request pick made "human" a value that agent-written
 * HTML could forge straight into the agent's own feedback stream.
 */
export const CreateCommentBodySchema = z
  .object({
    frameId: z.string(),
    x: z.number(),
    y: z.number(),
    text: z.string().min(1).max(MAX_COMMENT_CHARS, `comment text must be at most ${MAX_COMMENT_CHARS} characters`),
    parentId: z.string().nullable().optional(),
  })
  // strict, so an attempt to set `author` is a loud 400 rather than a silently dropped key.
  .strict();
export type CreateCommentBody = z.infer<typeof CreateCommentBodySchema>;

/** PATCH /api/frames/:id — moving a frame is the one edit the canvas itself makes. */
export const MoveFrameBodySchema = z.object({ x: z.number(), y: z.number() }).strict();
export type MoveFrameBody = z.infer<typeof MoveFrameBodySchema>;

/** PATCH /api/comments/:id */
export const UpdateCommentBodySchema = z
  .object({
    resolved: z.boolean().optional(),
    text: z.string().min(1).optional(),
  })
  .refine((patch) => patch.resolved !== undefined || patch.text !== undefined, {
    message: "patch must set at least one of `resolved` or `text`",
  });
export type UpdateCommentBody = z.infer<typeof UpdateCommentBodySchema>;

/** GET /api/comments?frameId=&since=&includeResolved=&author= — values arrive as strings. */
const queryBool = z
  .enum(["true", "false", "1", "0"])
  .transform((value) => value === "true" || value === "1");

export const ListCommentsQuerySchema = z.object({
  frameId: z.string().optional(),
  since: z.string().optional(),
  includeResolved: queryBool.optional(),
  author: AuthorSchema.optional(),
  repo: z.string().optional(),
});
export type ListCommentsQuery = z.infer<typeof ListCommentsQuerySchema>;

// ---------- SSE ----------

export const SSE_EVENT_NAMES = [
  "frame.created",
  "frame.updated",
  "frame.deleted",
  "comment.created",
  "comment.updated",
  "comment.deleted",
] as const;

export const SseEventNameSchema = z.enum(SSE_EVENT_NAMES);
export type SseEventName = z.infer<typeof SseEventNameSchema>;

export const HealthSchema = z.object({
  ok: z.literal(true),
  frames: z.number().int(),
  comments: z.number().int(),
  // True when this server also speaks MCP over HTTP at /mcp, so a joining agent bridges to it
  // instead of running its own stdio MCP server. Optional so older servers still validate.
  mcp: z.boolean().optional(),
  // The running server's version, so a pinned service install can be verified from outside.
  version: z.string().optional(),
});
export type Health = z.infer<typeof HealthSchema>;
