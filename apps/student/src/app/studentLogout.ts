import {
  buildWebsiteLogoutConfirmationUrl,
} from "@zoeskoul/auth-client";

export function buildStudentLogoutUrl(args: {
  websiteOrigin: string;
  locale: string;
}): string {
  return buildWebsiteLogoutConfirmationUrl(args);
}
