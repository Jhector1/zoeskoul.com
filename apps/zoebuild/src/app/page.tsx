import { ZoeBuildLanding } from "@/components/builder/ZoeBuildLanding";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { initialHomepageAttemptScope } from "@/lib/build/initialBuildGenerationAuthority";
export const dynamic = "force-dynamic";
export default async function ZoeBuildHomePage() {
  const access=await loadCurrentBuildAccessSnapshot();
  return <ZoeBuildLanding attemptScope={access.userId?initialHomepageAttemptScope(access.userId):null} />;
}
