import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=readFileSync(new URL("./BuilderCommercialManager.tsx",import.meta.url),"utf8");
const page=readFileSync(new URL("./BuilderBillingPlansPage.tsx",import.meta.url),"utf8");
describe("Commercial policy manager ownership",()=>{
 it("uses the existing Admin billing page and client",()=>{expect(page).toContain("<BuilderCommercialManager apiOrigin={apiOrigin}/>");expect(source).toContain('from "@/lib/adminApi"');expect(source).not.toContain("@zoeskoul/platform-server");});
 it("requires revision CAS and confirmation and blocks uncertain retries",()=>{expect(source).toContain("!editable||!dirty||!confirm");expect(source).toContain("expectedRevisionId:report.active.id");expect(source).toContain("response.status===409");expect(source).toContain("!conflict");expect(source).toContain("Publication could not be confirmed");});
 it("describes paid proposals and keeps history as drafts",()=>{expect(source).toContain("proposals only");expect(source).toContain("Existing issued grants and historical payments are preserved");expect(source).toContain("setDraft(row.configuration)");});
});
