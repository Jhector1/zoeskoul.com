import {
  isPublicMediaQuery, publicMediaInventory, BuildExecutorContractError,
  classifyTanstackBrowserHostRecovery, classifyTanstackRuntimeHostRecovery,
  BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES,
  parseTrustedBuildJobRequest,
  parseDetachedTanstackBuildRequest,
  DETACHED_TANSTACK_BINARY_LIMITS,
  BUILD_EXECUTOR_LIMITS,
  BUILD_EXECUTOR_BINARY_LIMITS,
  ZOEBUILD_PROJECT_LIMITS,
} from "./index";

import {
  describe,
  expect,
  it,
} from "vitest";

function bootstrapRequest() {
  return {
    protocolVersion: 1,
    operation:
      "dependency-lock-bootstrap",
    buildProjectId:
      "build_1",
    sourceVersion: 2,
    stackId:
      "tanstack-start-v1",
    templateId:
      "tanstack-start-v1",
    files: [
      {
        path:
          "package.json",
        content:
          '{"name":"example"}',
      },
      {
        path:
          "src/App.tsx",
        content:
          "export default function App() { return null; }",
      },
    ],
  };
}

function productionRequest() {
  return {
    ...bootstrapRequest(),
    operation:
      "production-build",
    files: [
      ...bootstrapRequest().files,
      {
        path:
          "pnpm-lock.yaml",
        content:
          "lockfileVersion: '9.0'\n",
      },
    ],
  };
}

describe(
  "trusted Build executor contract",
  () => {
    it("publishes the shared bounded HTTP request limit",()=>{
      expect(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES).toBe(96*1024*1024);
    });
    it(
      "accepts the narrow lock-bootstrap request shape",
      () => {
        expect(
          parseTrustedBuildJobRequest(
            bootstrapRequest(),
          ),
        ).toMatchObject({
          protocolVersion: 1,
          operation:
            "dependency-lock-bootstrap",
          buildProjectId:
            "build_1",
          sourceVersion: 2,
          stackId:
            "tanstack-start-v1",
          templateId:
            "tanstack-start-v1",
        });
      },
    );

    it(
      "accepts the narrow production-build request shape",
      () => {
        expect(
          parseTrustedBuildJobRequest(
            productionRequest(),
          ),
        ).toMatchObject({
          protocolVersion: 1,
          operation:
            "production-build",
          buildProjectId:
            "build_1",
          sourceVersion: 2,
          stackId:
            "tanstack-start-v1",
          templateId:
            "tanstack-start-v1",
        });
      },
    );

    it(
      "rejects command, shell, cwd, env, network, image, and argv fields for every trusted operation",
      () => {
        for (
          const base of [
            bootstrapRequest(),
            productionRequest(),
          ]
        ) {
          for (
            const key of [
              "command",
              "argv",
              "shell",
              "cwd",
              "env",
              "network",
              "image",
            ]
          ) {
            expect(
              () =>
                parseTrustedBuildJobRequest({
                  ...base,
                  [key]:
                    "not-allowed",
                }),
            ).toThrow(
              BuildExecutorContractError,
            );
          }
        }
      },
    );

    it(
      "rejects traversal and duplicate paths",
      () => {
        expect(
          () =>
            parseTrustedBuildJobRequest({
              ...bootstrapRequest(),
              files: [
                ...bootstrapRequest()
                  .files,
                {
                  path:
                    "../escape.txt",
                  content: "x",
                },
              ],
            }),
        ).toThrow(
          /unsafe executor file path/i,
        );

        expect(
          () =>
            parseTrustedBuildJobRequest({
              ...bootstrapRequest(),
              files: [
                {
                  path:
                    "package.json",
                  content: "{}",
                },
                {
                  path:
                    "PACKAGE.JSON",
                  content: "{}",
                },
              ],
            }),
        ).toThrow(
          /duplicate executor file path/i,
        );
      },
    );

    it(
      "requires opposite lockfile states for bootstrap and production build",
      () => {
        expect(
          () =>
            parseTrustedBuildJobRequest({
              ...bootstrapRequest(),
              files: [
                ...bootstrapRequest()
                  .files,
                {
                  path:
                    "pnpm-lock.yaml",
                  content:
                    "lockfileVersion: '9.0'",
                },
              ],
            }),
        ).toThrow(
          /requires pnpm-lock\.yaml to be absent/i,
        );

        expect(
          () =>
            parseTrustedBuildJobRequest({
              ...productionRequest(),
              files:
                bootstrapRequest()
                  .files,
            }),
        ).toThrow(
          /requires a non-empty pnpm-lock\.yaml/i,
        );
      },
    );
    it("uses the ZoeBuild workspace policy for detached media instead of an 8 MiB side limit", () => {
      expect(BUILD_EXECUTOR_LIMITS.files).toBe(ZOEBUILD_PROJECT_LIMITS.maxFiles);
      expect(BUILD_EXECUTOR_LIMITS.fileBytes).toBe(ZOEBUILD_PROJECT_LIMITS.maxTextFileBytes);
      expect(BUILD_EXECUTOR_BINARY_LIMITS.files).toBe(ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles);
      expect(DETACHED_TANSTACK_BINARY_LIMITS.totalBytes).toBe(ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes);
      const request = {
        protocolVersion: 1, operation: "production-build", buildProjectId: "build_1", sourceVersion: 2,
        stackId: "tanstack-start-v1", templateId: "tanstack-start-v1",
        files: [{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'"}],
        transport: "detached-media-v1",
        binaryManifest: [{path:"public/large.png",mimeType:"image/png",sizeBytes:12*1024*1024,checksum:`sha256:${"a".repeat(64)}`}],
      };
      expect(parseDetachedTanstackBuildRequest(request).binaryManifest[0]?.sizeBytes).toBe(12 * 1024 * 1024);
    });

  },
);

describe("trusted TanStack managed image transport", () => {
  const image = {
    path: "public/pilot-red.png", encoding: "base64" as const,
    data: "YWJj", mimeType: "image/png" as const,
    sizeBytes: 3, checksum: `sha256:${"a".repeat(64)}`,
  };
  it("accepts bounded image bytes on production operations without touching the text files", () => {
    const parsed = parseTrustedBuildJobRequest({...productionRequest(), binaryFiles:[image]});
    expect(parsed.operation).toBe("production-build");
    if (parsed.operation === "production-build") {
      expect(parsed.binaryFiles).toEqual([image]);
      expect(parsed.files.find(file => file.path === "public/pilot-red.png")).toBeUndefined();
    }
  });
  it("rejects image bytes in dependency bootstrap and unsafe binary capabilities", () => {
    expect(() => parseTrustedBuildJobRequest({...bootstrapRequest(),binaryFiles:[image]})).toThrow(BuildExecutorContractError);
    for (const bad of [
      {...image,path:"../escape.png"},
      {...image,path:"public/readme.ts"},
      {...image,mimeType:"image/svg+xml"},
      {...image,sizeBytes:4},
      {...image,data:"not base64"},
      {...image,checksum:"sha256:"+"x".repeat(64)},
      {...image,encoding:"utf8"},
      {...image,objectKey:"private/secret"},
    ]) expect(() => parseTrustedBuildJobRequest({...productionRequest(),binaryFiles:[bad]})).toThrow(BuildExecutorContractError);
    expect(() => parseTrustedBuildJobRequest({...productionRequest(),binaryFiles:[image,{...image,path:"PUBLIC/PILOT-RED.PNG"}]}))
      .toThrow(BuildExecutorContractError);
    expect(() => parseTrustedBuildJobRequest({...productionRequest(),files:[...productionRequest().files,{path:image.path,content:""}],binaryFiles:[image]}))
      .toThrow(BuildExecutorContractError);
  });
  it("rejects malformed transport counts and over-limit images without object access", () => {
    expect(() => parseTrustedBuildJobRequest({...productionRequest(),binaryFiles:"wrong"})).toThrow(BuildExecutorContractError);
    const tooLarge={...image,sizeBytes:BUILD_EXECUTOR_BINARY_LIMITS.fileBytes+1};
    expect(() => parseTrustedBuildJobRequest({...productionRequest(),binaryFiles:[tooLarge]})).toThrow(BuildExecutorContractError);
    expect(() => parseTrustedBuildJobRequest({...productionRequest(),binaryFiles:[image,...Array.from({length:BUILD_EXECUTOR_BINARY_LIMITS.files},(_,i)=>({...image,path:`public/image-${i}.png`}))]}))
      .toThrow(BuildExecutorContractError);
  });
});


it("classifies only failed browser host outcomes as retryable",()=>{
  for(const [code,classification] of [["BROWSER_RENDERER_BUSY","temporary-capacity"],["BROWSER_RENDERER_UNAVAILABLE","recoverable-infrastructure"],["BROWSER_VERIFICATION_DEADLINE","recoverable-infrastructure"]]){
    expect(classifyTanstackBrowserHostRecovery({state:"failed",stage:"browser",browserDiagnostic:code})).toBe(classification);
    expect(classifyTanstackBrowserHostRecovery({state:"passed",stage:"browser",browserDiagnostic:code})).toBeNull();
    expect(classifyTanstackBrowserHostRecovery({state:"failed",stage:"ssr",browserDiagnostic:code})).toBeNull();
  }
  for(const code of ["BROWSER_PAGE_EXCEPTION","BROWSER_HYDRATION_MISMATCH","BROWSER_REQUEST_POLICY_BLOCKED","BROWSER_POLICY_NAVIGATION","BROWSER_POLICY_METHOD","BROWSER_POLICY_ENDPOINT","BROWSER_POLICY_REQUEST_SHAPE","BROWSER_FUNCTIONAL_STEP_FAILED","BROWSER_RELAY_FAILURE","BROWSER_RESOURCE_UNAVAILABLE",null])
    expect(classifyTanstackBrowserHostRecovery({state:"failed",stage:"browser",browserDiagnostic:code})).toBeNull();
  expect(classifyTanstackBrowserHostRecovery(null)).toBeNull();
});

it("shares only confirmed runtime transport recovery, not health response or database failures",()=>{
  expect(classifyTanstackRuntimeHostRecovery({state:"failed",stage:"health",healthDiagnostic:"HEALTH_TRANSPORT_UNCONFIRMED"})).toBe("recoverable-infrastructure");
  expect(classifyTanstackRuntimeHostRecovery({state:"failed",stage:"health",healthDiagnostic:"HEALTH_TRANSPORT_BUSY"})).toBe("temporary-capacity");
  expect(classifyTanstackRuntimeHostRecovery({state:"failed",stage:"health",healthDiagnostic:"HEALTH_TRANSPORT_DOCKER_UNAVAILABLE"})).toBe("recoverable-infrastructure");
  expect(classifyTanstackRuntimeHostRecovery({state:"failed",stage:"ssr",ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:"queue_capacity"}})).toBe("temporary-capacity");
  expect(classifyTanstackRuntimeHostRecovery({state:"failed",stage:"ssr",ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:"docker_exec_attach"}})).toBe("recoverable-infrastructure");
  for(const healthDiagnostic of ["HEALTH_ENDPOINT_NOT_FOUND","HEALTH_ENDPOINT_SERVER_ERROR","HEALTH_ENDPOINT_PAYLOAD_INVALID","HEALTH_DATABASE_UNCONFIRMED","HEALTH_SSR_UNCONFIRMED","OTHER"])
    expect(classifyTanstackRuntimeHostRecovery({state:"failed",stage:"health",healthDiagnostic})).toBeNull();
  expect(classifyTanstackRuntimeHostRecovery({state:"passed",stage:"health",healthDiagnostic:"HEALTH_TRANSPORT_BUSY"})).toBeNull();
  expect(classifyTanstackRuntimeHostRecovery({state:"failed",stage:"ssr",ssrDiagnostic:{code:"SSR_TRANSPORT_FAILURE",stage:"deadline"}})).toBeNull();
});

describe("public media wire contract",()=>{
  it("admits the exact empty q value and only existing bounded cache keys",()=>{
    for(const query of ["","?q=","?v=abc.1","?t=123","?version=a_b","?cache=foo-bar"])
      expect(isPublicMediaQuery(query)).toBe(true);
    for(const query of ["?q","?q=0","?q=%20","?Q=","?%71=","?q=&","?q=&q=","?q=&v=1",
      "?import","?raw","?q=&import","?url&import","?worker","?v=","?t="+"x".repeat(129),"?other="])
      expect(isPublicMediaQuery(query)).toBe(false);
  });
  it("takes required paths exclusively from admitted descriptors",()=>{
    const files=[
      {path:"src/app.tsx",content:[
        '// "/media/missing.png"', 'const example = "/media/example.mp4";',
        'if (false) play("/media/unused.mp4");', 'const src = `/media/${id}.png`;',
        'const external = "https://example.com/media/other.jpg";',
        'const malformed = "/media/100%zz.png";', 'const ok = "/media/a%20b.png?q=";',
      ].join("\n")},
      {path:"src/app.css",content:'/* url(/media/example.woff2) */'},
      {path:"index.html",content:'<!-- <img src="/media/example.png"> -->'},
    ];
    const file={path:"public/media/a b.png",encoding:"base64" as const,mimeType:"image/png" as const,
      sizeBytes:1,checksum:"sha256:"+"a".repeat(64),data:"YQ=="};
    expect(publicMediaInventory({files}).size).toBe(0);
    expect([...publicMediaInventory({files,binaryFiles:[file]}).keys()]).toEqual(["/media/a b.png"]);
    for(const binaryFiles of [[file,file],[{...file,data:""}],[{...file,path:"public/media/../bad.png"}],
      [{...file,checksum:"bad"}],[{...file,path:"public/media/a.jpg"}]])
      expect(()=>publicMediaInventory({files,binaryFiles})).toThrow(BuildExecutorContractError);
  });
});
