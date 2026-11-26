export const settleDueDailyMenusTool = {
  name: 'settle_due_daily_menus', title: "Settle an eligible menu under the enabled policy",
  description: "For a 19:00 America/Toronto task, provide date as today's Toronto date. Preview with dryRun=true and pass the preview revision as expectedRevision with dryRun=false. This path never processes past dates. It skips missing or ambiguous menus, pending intake drafts and previously settled menus. Omit date only for the legacy prior-day policy. Explicit reports and existing debits take precedence; adjust only the difference. Treat personal checks as reminders, and do not invent actual intake, times or supplement use. Report pending accounting issues and never bypass stock baselines.",
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    date: { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$', description: "Toronto local date for the single-day path, eligible only today at or after 19:00." },
    dryRun: { type: 'boolean', default: true, description: "Preview by default. Set false to apply the enabled policy." },
    expectedRevision: { type: 'integer', minimum: 0, description: "Revision from the single-day preview. Required when applying a dated settlement." },
  } },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
