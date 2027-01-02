import type {Prisma} from "@zoeskoul/db";
export const resourcesV1 = {
  contacts: "mail_v1_contacts",
  subscribers: "mail_v1_subscribers",
  audiences: "mail_v1_audiences",
  mailboxes: "mail_v1_mailboxes",
  syncMessages: "mail_v1_sync_messages",
  historyMessages: "mail_v1_history_messages",
  attachmentBytes: "mail_v1_attachment_bytes",
  storageBytes: "mail_v1_storage_bytes",
  businessSends: "mail_v1_business_sends",
  transactionalSends: "mail_v1_transactional_sends",
  marketingSends: "mail_v1_marketing_sends",
  campaignConcurrency: "mail_v1_campaign_concurrency",
  automations: "mail_v1_automations",
  providerConnections: "mail_v1_provider_connections",
} as const satisfies Record<string,Prisma.PlatformResourceAccountCreateInput["resource"]>;
export type Limit = keyof typeof resourcesV1;
