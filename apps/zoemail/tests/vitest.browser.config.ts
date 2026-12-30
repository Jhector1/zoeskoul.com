import path from "node:path";
import {defineConfig} from "vitest/config";

// Resolve the same app-local imports as each Next host for the cross-host fixture.
export default defineConfig({
  resolve: {alias: [
    ...["lib/auth/buildHandoff","lib/appOrigins","lib/billing/v1FreeChatPresentation"].map(name=>({
      find:"@/"+name,replacement:path.resolve(__dirname,"../../zoebuild/src",name),
    })),
    {find:"@",replacement:path.resolve(__dirname,"../../web/src")},
  ]},
  test: {include:["tests/centralBrowser.test.mjs"],testTimeout:25000,hookTimeout:60000},
});
