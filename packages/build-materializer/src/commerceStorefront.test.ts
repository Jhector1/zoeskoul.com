import { describe, expect, it } from "vitest";
import type { ProjectSpecification } from "@zoeskoul/build-contracts";
import { materializeRegisteredBuildProject } from "./index";

const specification: ProjectSpecification = {
  version: 1,
  name: "Maison Example",
  projectType: "fullstack-app",
  targets: ["web"],
  requirements: {
    backend: true,
    database: false,
    auth: false,
    storage: false,
    payments: true,
    email: false,
    commerce: true,
  },
  pages: ["Home", "Shop", "Cart"],
  stackId: "tanstack-start-v1",
  commerce: { storefrontRuntime: "tanstack-start" },
  deployment: { preference: "managed-runtime" },
};

describe("TanStack commerce storefront materialization", () => {
  it("materializes the single registered full-stack template without legacy provider JavaScript", () => {
    const materialized = materializeRegisteredBuildProject({ specification, createdAt: 1 });
    expect(materialized.stackId).toBe("tanstack-start-v1");
    expect(materialized.templateId).toBe("tanstack-start-v1");
    const files = new Map(materialized.workspace.nodes
      .filter((node) => node.kind === "file")
      .map((node) => [node.id, node.content ?? ""]));
    expect(files.has("package.json")).toBe(true);
    expect(files.has("src/routes/__root.tsx")).toBe(true);
    expect(files.has("src/functions/siteInfo.functions.ts")).toBe(true);
    expect(files.has("src/commerce/provider.js")).toBe(false);
    expect(files.has("src/commerce/shopifyStorefront.js")).toBe(false);
    expect(files.get("package.json")).toContain("@tanstack/react-start");
    expect(materialized.dependencyLock).toEqual({
      manager: "pnpm",
      policy: "generate-once",
      lockfilePath: "pnpm-lock.yaml",
    });
  });
});

import {listBuildStacks} from "@zoeskoul/build-registry";
import {paymentSource} from "./paymentSource";
it("recreates the pinned server module for every registered commerce and payment baseline",()=>{
 const stacks=listBuildStacks().filter(stack=>stack.supportedCapabilities.some(c=>c==="commerce"||c==="payments"));
 expect(stacks.map(s=>s.id)).toEqual(["tanstack-start-v1"]);
 for(const stack of stacks)for(const [payments,commerce] of [[true,false],[false,true],[true,true]] as const){
  const spec={...specification,stackId:stack.id,requirements:{...specification.requirements,payments,commerce},commerce:commerce?specification.commerce:undefined};
  const generate=(createdAt:number)=>materializeRegisteredBuildProject({specification:spec,createdAt}).workspace;
  const preview=generate(1);
  const archived=JSON.stringify(preview);
  for(const workspace of [preview,generate(2),JSON.parse(archived) as typeof preview]){
    const files=workspace.nodes.filter(node=>node.kind==="file");
    const sdk=files.filter(node=>node.id==="src/server/zoePayments.server.ts");
    expect(sdk).toHaveLength(1);
    expect(sdk[0]?.content).toBe(paymentSource);
    expect(JSON.stringify(files)).not.toMatch(/sk_(test|live)_|whsec_|PAYMENT_VAULT_|PAYMENT_CONNECT_KEY|api\.stripe\.com/);
    expect(files.filter(file=>file.id!==sdk[0]?.id).some(file=>file.content?.includes("zoePayments.server"))).toBe(false);
  }
 }
});
