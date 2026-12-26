import "server-only";
import {prisma} from "../prisma";
import {grantTutoringMinutes, type TutoringGrantDb} from "../credits/tutoringGrant";
import {isStudentCampaignAudience, studentCampaignAudienceMatches} from "./studentCampaign";

export async function ensureStudentCampaignTutoringGrants(
  userId: string,
  now = new Date(),
  subscriber = false,
): Promise<number> {
  const campaigns = await prisma.studentCampaign.findMany({
    where: {
      enabled: true,
      status: "published",
      startsAt: { lte: now },
      endsAt: { gt: now },
      tutoringGrantMinutes: { not: null },
    },
    orderBy: [{ priority: "asc" }, { startsAt: "asc" }],
    select: {
      id: true,
      audience: true,
      tutoringGrantMinutes: true,
    },
  });

  let granted = 0;

  for (const campaign of campaigns) {
    const minutes = campaign.tutoringGrantMinutes;
    if (!minutes || !Number.isSafeInteger(minutes) || minutes <= 0) {
      continue;
    }

    if (
      !isStudentCampaignAudience(campaign.audience) ||
      !studentCampaignAudienceMatches(
        campaign.audience,
        subscriber,
      )
    ) {
      continue;
    }

    await grantTutoringMinutes({
      userId,
      minutes,
      kind: "admin_grant",
      idempotencyKey:
        `tutoring:student-campaign:${campaign.id}:user:${userId}:grant`,
      meta: {
        source: "student_campaign",
        campaignId: campaign.id,
        promotional: true,
        refundable: false,
      },
    }, prisma as unknown as TutoringGrantDb);

    granted += 1;
  }

  return granted;
}
