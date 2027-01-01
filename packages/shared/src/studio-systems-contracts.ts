import { patchOf } from "./zod-patch.js";
import { z } from "zod";

export const STUDIO_AUDIENCE_TARGET_KINDS = ["studio", "department", "team", "role", "project", "user"] as const;
export const studioAudienceTargetSchema = z.object({
  kind: z.enum(STUDIO_AUDIENCE_TARGET_KINDS),
  id: z.string().trim().min(1).max(160).optional(),
});
export const studioAudienceSchema = z.object({
  mode: z.enum(["all", "include", "exclude"]).default("all"),
  targets: z.array(studioAudienceTargetSchema).max(200).default([]),
}).superRefine((audience, ctx) => {
  if (audience.mode !== "all" && audience.targets.length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["targets"], message: "Targeted audiences require at least one target." });
});
export type StudioAudience = z.infer<typeof studioAudienceSchema>;

export const PACKET_KINDS = ["onboarding", "training", "guide", "policy", "handoff"] as const;
export type PacketKind = typeof PACKET_KINDS[number];
/** Which clients and contractors can read a packet. */
export const packetOutsideSchema = z.object({
  mode: z.enum(["none", "all", "include"]).default("none"),
  targets: z.array(z.object({ kind: z.enum(["user", "project"]), id: z.string().trim().min(1).max(160) })).max(200).default([]),
});
export type PacketOutside = z.infer<typeof packetOutsideSchema>;
export const packetSettingsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000),
  kind: z.enum(PACKET_KINDS),
  coverColor: z.string().regex(/^#[0-9a-f]{6}$/i).nullable(),
  coverItemId: z.string().trim().min(1).max(160).nullable(),
  audience: studioAudienceSchema,
  outside: packetOutsideSchema,
  required: z.boolean(),
  /** "new" leaves out everyone it already reaches. */
  startsFor: z.enum(["everyone", "new"]),
  dueDays: z.number().int().min(1).max(3650).nullable(),
  recertifyDays: z.number().int().min(1).max(3650).nullable(),
  recordCompletion: z.boolean(),
}).partial().strict();
export type PacketSettings = z.infer<typeof packetSettingsSchema>;

export const STUDIO_FORM_PURPOSES = ["general", "policy", "application", "onboarding", "access_request", "equipment", "incident", "completion", "release_signoff"] as const;
export const studioFormTemplateCreateSchema = z.object({
  templateKey: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200).optional(),
  key: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9-]*$/).optional(),
  audience: studioAudienceSchema.default({ mode: "all", targets: [] }),
});

export const STUDIO_FORM_FIELD_TYPES = ["short_text", "long_text", "number", "date", "email", "url", "select", "multi_select", "checkbox", "radio", "acknowledgement", "initials", "signature", "timezone"] as const;
export const studioFormFieldSchema = z.object({
  id: z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/),
  label: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional().default(""),
  type: z.enum(STUDIO_FORM_FIELD_TYPES),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(200)).max(100).default([]),
  profileMappingKey: z.string().trim().max(160).nullable().optional(),
  // One condition on a preceding selection/boolean field; the order rule prevents cycles.
  visibleWhen: z.object({
    fieldId: z.string().trim().min(1).max(120),
    equals: z.union([z.string().max(200), z.boolean()]),
  }).nullable().optional(),
});
export const studioFormSchemaDefinitionSchema = z.object({
  fields: z.array(studioFormFieldSchema).max(200),
}).superRefine((definition, ctx) => {
  const seen = new Set<string>();
  definition.fields.forEach((field, index) => {
    const key = field.id.toLowerCase();
    if (seen.has(key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields", index, "id"], message: "Form field identifiers must be unique." });
    seen.add(key);
    if (["select", "radio", "multi_select"].includes(field.type) && !field.options.length)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields", index, "options"], message: "Selection fields require options." });
    if (new Set(field.options.map((value) => value.toLowerCase())).size !== field.options.length)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields", index, "options"], message: "Options must be unique." });
    if (field.visibleWhen) {
      const source = definition.fields.slice(0, index).find((item) => item.id === field.visibleWhen?.fieldId);
      const value = field.visibleWhen.equals;
      if (!source) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields", index, "visibleWhen"], message: "Visibility conditions must reference an earlier field." });
      else if (["checkbox", "acknowledgement"].includes(source.type)) {
        if (typeof value !== "boolean") ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields", index, "visibleWhen"], message: "Boolean visibility conditions require true or false." });
      } else if (["select", "radio", "multi_select"].includes(source.type)) {
        if (typeof value !== "string" || !source.options.includes(value)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields", index, "visibleWhen"], message: "Visibility conditions must match an existing source option." });
      } else ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields", index, "visibleWhen"], message: "Visibility conditions require a selection or checkbox source." });
    }
  });
});
export const studioFormCreateSchema = z.object({
  key: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).default(""),
  purpose: z.enum(STUDIO_FORM_PURPOSES).default("general"),
  audience: studioAudienceSchema.default({ mode: "all", targets: [] }),
});
export const studioFormVersionCreateSchema = z.object({
  schema: studioFormSchemaDefinitionSchema,
  settings: z.object({
    allowDrafts: z.boolean().default(true),
    allowMultipleSubmissions: z.boolean().default(false),
    confirmationMessage: z.string().trim().max(1000).default("Submitted."),
    publicApplication: z.boolean().default(false),
    acceptingResponses: z.boolean().default(true),
    privacyNotice: z.string().trim().max(4000).default(""),
    notifyAdminsOnSubmission: z.boolean().default(true),
    // A deadline is advisory: late submissions remain possible while acceptingResponses is true.
    // ISO timestamps with offsets prevent ambiguity at daylight-saving transitions.
    dueAt: z.string().datetime({ offset: true }).nullable().default(null),
    reminderDaysBefore: z.number().int().min(1).max(30).nullable().default(null),
    remindWhenOverdue: z.boolean().default(false),
    // Unlike the deadline, these stop new answers.
    closesAt: z.string().datetime({ offset: true }).nullable().default(null),
    maxResponses: z.number().int().min(1).max(100_000).nullable().default(null),
  }).superRefine((settings, ctx) => {
    if (settings.reminderDaysBefore !== null && !settings.dueAt)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reminderDaysBefore"], message: "Reminders require a deadline." });
    if (settings.remindWhenOverdue && !settings.dueAt)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["remindWhenOverdue"], message: "Overdue reminders require a deadline." });
  }).default({ allowDrafts: true, allowMultipleSubmissions: false, confirmationMessage: "Submitted.", publicApplication: false, acceptingResponses: true, privacyNotice: "", notifyAdminsOnSubmission: true, dueAt: null, reminderDaysBefore: null, remindWhenOverdue: false, closesAt: null, maxResponses: null }),
  publish: z.boolean().default(false),
});
export const studioFormSubmissionSchema = z.object({
  formVersionId: z.string().trim().min(1).max(160),
  answers: z.record(z.string(), z.unknown()),
  respondentName: z.string().trim().max(200).nullable().optional(),
  respondentEmail: z.string().trim().email().max(320).nullable().optional(),
});
export const publicApplicationSubmissionSchema = studioFormSubmissionSchema.extend({
  privacyAccepted: z.literal(true),
  website: z.string().trim().max(200).optional().default(""),
});
export const STUDIO_APPLICATION_STATUSES = ["submitted", "under_review", "approved", "rejected", "converted"] as const;
export const STUDIO_APPLICATION_REVIEW_STATUSES = ["under_review", "approved", "rejected"] as const;
export const STUDIO_APPLICATION_LIST_DEFAULT_LIMIT = 50;
export const STUDIO_APPLICATION_LIST_MAX_LIMIT = 100;
export const studioApplicationListQuerySchema = z.object({
  q: z.string().trim().max(200).optional().default(""),
  status: z.enum(STUDIO_APPLICATION_STATUSES).optional(),
  formId: z.string().trim().min(1).max(160).optional(),
  cursor: z.string().trim().min(1).max(2048).optional(),
  limit: z.coerce.number().int().min(1).max(STUDIO_APPLICATION_LIST_MAX_LIMIT).optional().default(STUDIO_APPLICATION_LIST_DEFAULT_LIMIT),
});
export const studioApplicationReviewSchema = z.object({
  expectedUpdatedAt: z.string().datetime({ offset: true }),
  status: z.enum(STUDIO_APPLICATION_REVIEW_STATUSES),
  note: z.string().trim().max(5000).default(""),
});
export const studioApplicationConversionSchema = z.object({
  expectedUpdatedAt: z.string().datetime({ offset: true }),
  username: z.string().trim().min(2).max(80),
  selectedFieldIds: z.array(z.string().trim().min(1).max(120)).max(100).default([]),
  onboardingVersionId: z.string().trim().min(1).max(160).nullable().optional(),
});

export const STUDIO_POLICY_ACCEPTANCE_MODES = ["none", "acknowledge", "initials", "signature", "form"] as const;
export const studioPolicyCreateSchema = z.object({
  key: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(2000).default(""),
  audience: studioAudienceSchema.default({ mode: "all", targets: [] }),
  requiredForAccess: z.boolean().default(false),
  recordAcceptance: z.boolean().default(false),
});
export const studioPolicyUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  audience: studioAudienceSchema,
  requiredForAccess: z.boolean(),
  recordAcceptance: z.boolean(),
  archived: z.boolean(),
}).partial();
export const studioPolicyVersionCreateSchema = z.object({
  versionLabel: z.string().trim().min(1).max(80),
  bodyMarkdown: z.string().min(1).max(250_000),
  acceptanceMode: z.enum(STUDIO_POLICY_ACCEPTANCE_MODES).default("acknowledge"),
  formVersionId: z.string().trim().min(1).max(160).nullable().optional(),
  effectiveAt: z.coerce.date().nullable().optional(),
  publish: z.boolean().default(false),
});
export const studioPolicyAcceptanceSchema = z.object({
  mode: z.enum(STUDIO_POLICY_ACCEPTANCE_MODES),
  initials: z.string().trim().max(20).nullable().optional(),
  signature: z.string().trim().max(300).nullable().optional(),
  formSubmissionId: z.string().trim().min(1).max(160).nullable().optional(),
});

export const STUDIO_ANNOUNCEMENT_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const studioAnnouncementCreateSchema = z.object({
  createIntentId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(20_000),
  audience: studioAudienceSchema.default({ mode: "all", targets: [] }),
  priority: z.enum(STUDIO_ANNOUNCEMENT_PRIORITIES).default("normal"),
  /** The project it's about; the player portal shows it on that project's page. */
  projectId: z.string().max(200).nullish(),
  requiresAcknowledgement: z.boolean().default(false),
  discordDeliveryRequested: z.boolean().default(false),
  /** Also shown as a banner on Home until bannerEndsAt (or until ended). */
  homeBanner: z.boolean().default(false),
  /** Where it's posted: the studio (Inbox and Chat), the player portal,
   *  and/or every client account (their portal and Inbox). */
  channels: z.array(z.enum(["studio", "player", "client"])).min(1).max(3).default(["studio"]),
  bannerEndsAt: z.coerce.date().nullable().optional(),
  scheduledAt: z.coerce.date().nullable().optional(),
});
/** Editable content is independent from scheduling; the revision is the
 * compare-and-swap token shared with publication and rescheduling. */
export const studioAnnouncementDraftEditSchema = studioAnnouncementCreateSchema
  .omit({ scheduledAt: true, createIntentId: true })
  .extend({ revision: z.number().int().min(1) });
export const studioAnnouncementAudiencePreviewSchema = z.object({
  audience: studioAudienceSchema,
  channels: z.array(z.enum(["studio", "player", "client"])).min(1).max(3).default(["studio"]),
});

export const studioAnnouncementScheduleSchema = z.object({
  revision: z.number().int().min(1),
  scheduledAt: z.coerce.date().nullable(),
});

export const STUDIO_ONBOARDING_STEP_KINDS = ["packet", "policy", "form"] as const;
export const studioOnboardingStepInputSchema = z.object({
  kind: z.enum(STUDIO_ONBOARDING_STEP_KINDS),
  resourceId: z.string().trim().min(1).max(160),
  required: z.boolean().default(true),
});
export const studioOnboardingPlanCreateSchema = z.object({
  key: z.string().trim().min(1).max(120).regex(/^[a-z0-9][a-z0-9-]*$/),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).default(""),
  audience: studioAudienceSchema.default({ mode: "all", targets: [] }),
});
export const studioOnboardingPlanVersionCreateSchema = z.object({
  versionLabel: z.string().trim().min(1).max(80),
  steps: z.array(studioOnboardingStepInputSchema).min(1).max(200),
  dueAfterDays: z.number().int().min(1).max(3650).nullable().optional(),
  reminderDaysBefore: z.number().int().min(0).max(3650).nullable().optional(),
  escalationDaysAfter: z.number().int().min(0).max(3650).nullable().optional(),
  supersedePreviousAssignments: z.boolean().default(false),
  publish: z.boolean().default(false),
}).superRefine((value, ctx) => {
  const seen = new Set<string>();
  for (const [index, step] of value.steps.entries()) {
    const key = `${step.kind}:${step.resourceId}`;
    if (seen.has(key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["steps", index], message: "An onboarding resource can appear only once in a version." });
    seen.add(key);
  }
});
export const STUDIO_ONBOARDING_ASSIGNMENT_ACTIONS = ["revoke", "cancel", "reactivate"] as const;
export const studioOnboardingAssignmentLifecycleSchema = z.object({
  action: z.enum(STUDIO_ONBOARDING_ASSIGNMENT_ACTIONS),
  reason: z.string().trim().max(2000).default(""),
});
export type StudioOnboardingStepInput = z.infer<typeof studioOnboardingStepInputSchema>;

export const STUDIO_OFFBOARDING_EQUIPMENT_STATUSES = ["pending", "returned", "waived"] as const;
export const studioOffboardingCreateSchema = z.object({
  userId: z.string().trim().min(1).max(160),
  handoffUserId: z.string().trim().min(1).max(160).nullable().optional(),
  scheduledFor: z.coerce.date().nullable().optional(),
  reason: z.string().trim().max(2000).default(""),
  notes: z.string().trim().max(5000).default(""),
});
export const studioOffboardingPreviewSchema = studioOffboardingCreateSchema.pick({ userId: true, handoffUserId: true });
export const studioOffboardingEquipmentSchema = z.object({
  expectedRevision: z.number().int().positive(),
  status: z.enum(["returned", "waived"]),
  note: z.string().trim().max(5000).default(""),
  libraryItemIds: z.array(z.string().trim().min(1).max(160)).max(50).default([]),
}).superRefine((value, ctx) => {
  if (value.status === "waived" && !value.note.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["note"], message: "Record why the equipment-return requirement is being waived." });
  }
});
export const studioOffboardingExecuteSchema = z.object({
  expectedRevision: z.number().int().positive(),
  handoffUserId: z.string().trim().min(1).max(160).nullable().optional(),
  confirmation: z.literal("OFFBOARD"),
});
export const studioOffboardingReturnSchema = z.object({
  expectedRevision: z.number().int().positive(),
  confirmation: z.literal("RETURN"),
  reason: z.string().trim().min(10).max(2000),
  accountType: z.enum(["employee", "contractor", "client", "guest"]),
  accessExpiresAt: z.coerce.date().nullable().default(null),
});
export const studioOffboardingCancelSchema = z.object({
  expectedRevision: z.number().int().positive(),
  reason: z.string().trim().min(1).max(2000),
});

