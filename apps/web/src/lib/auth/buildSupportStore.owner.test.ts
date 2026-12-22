import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
const store=readFileSync(new URL("./buildSupportStore.ts",import.meta.url),"utf8");
const route=readFileSync(new URL("../../app/api/admin/zoebuild-support/route.ts",import.meta.url),"utf8");
describe("delegated support central authority contract",()=>{
  it("requires database administrator access and explicit target confirmation",()=>{
    expect(route).toContain("access.capabilities.isAdmin");
    expect(route).toContain("body.targetId!==target.id");
    expect(route).toContain("body.confirmed!==true");
    expect(route).toContain("isAppMutationOriginAllowed");
  });
  it("exchanges only unused unexpired tickets and records actor, target and audit",()=>{
    expect(store).toContain('s."sessionHash" IS NULL');
    expect(store).toContain('s."expiresAt">(clock_timestamp()');
    expect(store).toContain('ae.epoch=s."actorEpoch"');
    expect(store).toContain('te.epoch=s."targetEpoch"');
    expect(store).toContain("readSupportSessionDurationMinutes");
    expect(store).toContain("readGenerationAuthority");
    expect(store).toContain('"ZoeBuildSupportAudit"');
    expect(store).toContain('await audit(tx,rows[0]!,"exited")');
  });
  it("renews sessions via a configurable, revalidated administrator extension",()=>{
    expect(store).toContain("ZOEBUILD_ADMIN_SUPPORT_ENABLED!==\"1\"");
    expect(store).toContain("extendSupportSession");
    expect(store).toContain("readSupportSessionExtensionMinutes");
    expect(store).toContain("'admin'::\"UserRole\"=ANY(actor.roles)");
    expect(store).toContain("GREATEST(\"expiresAt\",(clock_timestamp()");
    expect(store).toContain('audit(tx,rows[0],"extended:"+minutes+"m")');
  });
});
