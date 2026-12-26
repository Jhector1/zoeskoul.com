// Compatibility facade; the shared platform package owns the implementation.
export { resolveEmailSenderSettings } from "@zoeskoul/platform-server/email/senderConfig";
export type EmailSenderPurpose = Exclude<import("@zoeskoul/platform-server/email/senderConfig").EmailSenderPurpose, "generation-completion">;
