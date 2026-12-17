// Request body shapes of the hub's HTTP API, and the size limits that go with them.
import { z } from "zod";
import { t } from "./i18n.js";

export const MAX_SINGLE_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_JSON_BODY_BYTES = 40 * 1024 * 1024;
export const MAX_SINGLE_FILE_BYTES = 12 * 1024 * 1024;
export const MAX_FILES_PER_MESSAGE = 10;
export const ALLOWED_IMAGE_MIMES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export const AgentIdSchema = z.string().trim().min(1);
export const PermissionModeSchema = z.enum(["approve-all", "approve-reads", "manual"]);

export const ChatImageInputSchema = z.object({
  name: z.string().max(200).optional(),
  mimeType: z
    .string()
    .transform((m) => m.trim().toLowerCase())
    .refine((m) => m in ALLOWED_IMAGE_MIMES, {
      message: t("unsupportedImageFormat"),
    }),
  data: z.string().min(1),
});

export const LeadBodySchema = z.object({
  agent: AgentIdSchema,
  groupId: z.string().optional(),
});

export const WarmSessionBodySchema = z.object({
  groupId: z.string().min(1),
});

export const ChatFileInputSchema = z.object({
  name: z.string().min(1),
  mimeType: z.string().optional(),
  data: z.string().min(1),
});

export const ChatBodySchema = z
  .object({
    groupId: z.string().optional(),
    prompt: z.string().optional().default(""),
    images: z.array(ChatImageInputSchema).max(6).optional(),
    files: z.array(ChatFileInputSchema).max(MAX_FILES_PER_MESSAGE).optional(),
    steer: z.boolean().optional(),
    reuseMessageId: z.string().optional(),
    replaceAssistantMessageId: z.string().optional(),
    leadAgent: AgentIdSchema.optional(),
    cwd: z.string().optional(),
    session: z.string().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
  })
  .refine(
    (v) =>
      v.prompt.trim().length > 0 ||
      (v.images?.length ?? 0) > 0 ||
      (v.files?.length ?? 0) > 0 ||
      Boolean(v.reuseMessageId?.trim()),
    {
      message: t("messageRequired"),
    },
  );

export const ModelAllowlistSchema = z.record(
  z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
  z.array(z.string().trim().min(1)).min(1).transform((ids) => [...new Set(ids)]),
).refine((list) => Object.keys(list).length > 0, { message: t("taskModelsRequired") });

export const CreateGroupBodySchema = z.object({
  title: z.string().optional(),
  leadAgent: AgentIdSchema.optional(),
  subAgents: z.array(AgentIdSchema).optional(),
  leadModel: z.string().optional(),
  modelAllowlist: ModelAllowlistSchema.optional(),
  leadEffort: z.string().optional(),
  cwd: z.string().optional(),
  extraDirs: z.array(z.string()).max(8).optional(),
});

export const UpdateGroupBodySchema = z.object({
  groupId: z.string().min(1),
  title: z.string().optional(),
  leadAgent: AgentIdSchema.optional(),
  subAgents: z.array(AgentIdSchema).optional(),
  archived: z.boolean().optional(),
  cwd: z.string().optional(),
  extraDirs: z.array(z.string()).max(8).optional(),
});

export const GroupModelBodySchema = z.object({
  groupId: z.string().optional(),
  agent: AgentIdSchema.optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
});

export const DeleteGroupBodySchema = z.object({
  groupId: z.string().min(1),
});

export const PublishBoardBodySchema = z.object({
  items: z
    .array(
      z.object({
        brief: z.string(),
        title: z.string().optional(),
        leadAgent: AgentIdSchema.optional(),
        leadModel: z.string().optional(),
        subAgents: z.array(AgentIdSchema).optional(),
        modelAllowlist: ModelAllowlistSchema.optional(),
        leadEffort: z.string().optional(),
        cwd: z.string().optional(),
        extraDirs: z.array(z.string()).max(8).optional(),
      }),
    )
    .min(1)
    .max(50),
  common: z.string().optional(),
});

export const ReportBoardBodySchema = z.object({
  groupId: z.string().min(1),
  depth: z.number().int().min(0).optional(),
  outcome: z.enum(["delivered", "failed"]),
  summary: z.string().min(1),
  deliverables: z
    .array(
      z.object({
        kind: z.enum(["file", "text", "link"]),
        path: z.string().optional(),
        note: z.string().optional(),
      }),
    )
    .max(50)
    .optional(),
  reason: z.string().optional(),
});

export const BoardActionBodySchema = z.object({
  groupId: z.string().min(1),
  action: z.enum(["confirm", "reject", "cancel", "retry", "resume"]),
  note: z.string().optional(),
  expectedStatus: z.enum(["queued", "running"]).optional(),
});

export const SessionChatBodySchema = z
  .object({
    sessionKey: z.string().min(1),
    prompt: z.string().optional().default(""),
    images: z.array(ChatImageInputSchema).max(6).optional(),
    files: z.array(ChatFileInputSchema).max(MAX_FILES_PER_MESSAGE).optional(),
    steer: z.boolean().optional(),
    reuseMessageId: z.string().optional(),
    replaceAssistantMessageId: z.string().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
  })
  .refine(
    (v) =>
      v.prompt.trim().length > 0 ||
      (v.images?.length ?? 0) > 0 ||
      (v.files?.length ?? 0) > 0 ||
      Boolean(v.reuseMessageId?.trim()),
    {
      message: t("messageRequired"),
    },
  );

export const SessionModelBodySchema = z.object({
  sessionKey: z.string().min(1),
  model: z.string().optional(),
  effort: z.string().optional(),
});

export const PeerCallBodySchema = z.object({
  targetAgent: AgentIdSchema,
  prompt: z.string().min(1),
  groupId: z.string().optional(),
  session: z.string().optional(),
  cwd: z.string().optional(),
  isolateWorktree: z.boolean().optional().default(false),
  model: z.string().optional(),
  effort: z.string().optional(),
  callerAgent: z.union([AgentIdSchema, z.literal("user")]).optional().default("user"),
  callerSession: z.string().optional().default("main"),
  depth: z.number().int().min(0).optional().default(0),
});

export const ContextSectionSchema = z.object({
  key: z.string().min(1),
  summary: z.string().optional(),
  content: z.string(),
});

export const ContextPutSchema = z.object({
  groupId: z.string().optional(),
  key: z.string().min(1),
  summary: z.string().optional(),
  content: z.string(),
  updatedBy: z.string().optional(),
  depth: z.number().int().min(0).optional(),
});

export const ContextReplaceSchema = z.object({
  groupId: z.string().optional(),
  common: z.string().optional(),
  sections: z.array(ContextSectionSchema).max(40).optional(),
  updatedBy: z.string().optional(),
});

export const OptionalCleanStringSchema = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);

export const WorkflowGateFileSchema = z.union([
  z.string(),
  z.object({
    path: z.string(),
    nonEmpty: z.boolean().optional(),
    mustContain: OptionalCleanStringSchema,
  }),
]);

export const WorkflowGateSchema = z.object({
  command: OptionalCleanStringSchema,
  timeoutSeconds: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined),
  files: z.array(WorkflowGateFileSchema).max(50).optional(),
  outputPattern: OptionalCleanStringSchema,
  maxRetries: z
    .number()
    .nullish()
    .transform((v) => v ?? undefined),
});

export const WorkflowSaveSchema = z.object({
  groupId: z.string().optional(),
  proposedBy: z.string().optional(),
  /** Background shared by every step; replaces the task's common section when given. */
  sharedContext: z.string().optional(),
  /** Named context sections; replaces the task's hand-written sections when given. */
  sections: z.array(ContextSectionSchema).max(40).optional(),
  steps: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().optional(),
        agent: z.string().min(1),
        model: OptionalCleanStringSchema,
        effort: OptionalCleanStringSchema,
        prompt: z.string().optional().default(""),
        dependsOn: z.array(z.string()).optional(),
        isolateWorktree: z.boolean().optional(),
        contextRefs: z.array(z.string()).optional(),
        gate: WorkflowGateSchema.nullish(),
        review: z
          .object({
            agent: z.string().optional(),
            model: OptionalCleanStringSchema,
            effort: OptionalCleanStringSchema,
            criteria: z.string().optional(),
            maxRounds: z.number().optional(),
          })
          .nullish(),
      }),
    )
    .max(20),
});

export const WorkflowGroupSchema = z.object({ groupId: z.string().min(1) });

export const LeadHandoffSchema = z.object({
  groupId: z.string().optional(),
  from: z.string().min(1),
  to: z.string().min(1),
  brief: z.string().min(1),
  depth: z.number().optional(),
});

export const ProgressUpdateSchema = z.object({
  groupId: z.string().optional(),
  goal: z.string().optional(),
  summary: z.string().optional(),
  items: z
    .array(
      z.object({
        title: z.string().min(1),
        status: z.enum(["pending", "in_progress", "completed", "blocked"]).optional().default("pending"),
        note: z.string().optional(),
      }),
    )
    .max(40)
    .optional(),
  updatedBy: z.string().optional(),
});

export const CancelBodySchema = z.object({
  sessionKey: z.string().min(1),
  /** The turn is interrupted to redirect it, not to stop the work; a message follows. */
  steer: z.boolean().optional(),
});

export const PermissionResolveSchema = z.object({
  requestId: z.string().min(1),
  optionId: z.string().min(1),
});

export const PermissionModeBodySchema = z.object({
  mode: PermissionModeSchema,
});

export const ResourceToggleSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean(),
  /** Only for this agent; omitted = for every agent. */
  agent: z.string().optional(),
  cwd: z.string().optional(),
  groupId: z.string().optional(),
});

export const ResourceSaveRuleSchema = z.object({
  name: z.string().min(1),
  scope: z.enum(["project", "global"]),
  content: z.string().min(1),
  cwd: z.string().optional(),
  groupId: z.string().optional(),
});

export const ResourceDeleteRuleSchema = z.object({
  id: z.string().min(1),
  cwd: z.string().optional(),
  groupId: z.string().optional(),
});

export const ResourceSyncSchema = z.object({
  cwd: z.string().optional(),
  groupId: z.string().optional(),
});

export const WorktreeMergeBodySchema = z.object({
  sessionKey: z.string().min(1),
  cleanup: z.boolean().optional().default(true),
});

export const WorktreeDiscardBodySchema = z.object({
  sessionKey: z.string().min(1),
});

export const ArtifactCreateSchema = z.object({
  groupId: z.string().optional(),
  sessionKey: z.string().optional(),
  agent: AgentIdSchema.optional(),
  title: z.string().min(1),
  kind: z.enum(["html", "svg", "mermaid"]).optional().default("html"),
  content: z.string().min(1),
  height: z.number().int().min(140).max(900).optional(),
  openWindow: z.boolean().optional(),
});

export const QuestionAskSchema = z.object({
  groupId: z.string().optional(),
  sessionKey: z.string().optional(),
  agent: AgentIdSchema.optional(),
  title: z.string().optional(),
  questions: z
    .array(
      z.object({
        id: z.string().optional(),
        question: z.string().min(1),
        type: z.enum(["single", "multi", "text"]).optional().default("single"),
        options: z.array(z.string()).optional(),
        placeholder: z.string().optional(),
      }),
    )
    .min(1),
  timeoutSeconds: z.number().min(5).max(600).optional(),
});

export const QuestionResolveSchema = z.object({
  questionId: z.string().min(1),
  answers: z.record(z.string(), z.unknown()).optional().default({}),
  cancelled: z.boolean().optional().default(false),
});

export const AgentSaveSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  color: z.string().optional(),
  darkColor: z.string().optional(),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  defaultModel: z.string().optional(),
  defaultEffort: z.string().optional(),
  models: z.array(z.string()).optional(),
});

export const AgentToggleSchema = z.object({
  id: z.string().min(1),
  enabled: z.boolean(),
});

export const AgentIdOnlySchema = z.object({
  id: z.string().min(1),
});

export const DefaultLeadSchema = z.object({
  id: z.string().min(1).nullable().optional(),
});

export const WorkspaceCwdSchema = z.object({
  cwd: z.string().min(1),
  groupId: z.string().optional(),
});

export const WorkspacePickSchema = z.object({
  initialDir: z.string().optional(),
});

/** Raster app icons shipped next to the UI files; anything else under /ui/icon* is a 404. */
