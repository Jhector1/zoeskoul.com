import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { NextRequest } from "next/server";

import { proxy } from "../../proxy";

import {
  GET,
  POST,
} from "@/app/api/internal/build/application-preview/[buildProjectId]/route";

import {
  nativePreviewApplicationOrigin,
} from "./reactPreviewApplicationOrigin";

import {
  admitNativePreviewApplication,
  serveNativePreviewApplication,
} from "./reactPreviewApplicationGateway";

vi.mock("./reactPreviewApplicationGateway", () => ({
  admitNativePreviewApplication: vi.fn(),
  serveNativePreviewApplication: vi.fn(),
  isNativePreviewAdmissionPath: (path: string) =>
    path === "/.well-known/zoebuild/admit",
}));

const project = "project_1";

const context = {
  params: Promise.resolve({
    buildProjectId: project,
  }),
};

let origin: string;
let host: string;

beforeEach(() => {
  vi.clearAllMocks();

  vi.stubEnv("NODE_ENV", "production");

  vi.stubEnv(
    "ZOEBUILD_EDITOR_ORIGIN",
    "https://build.zoeskoul.com",
  );

  vi.stubEnv(
    "ZOEBUILD_APPLICATION_PREVIEW_ORIGIN",
    "https://pages.dev",
  );

  vi.stubEnv(
    "ZOEBUILD_PREVIEW_ORIGIN_PROVIDER",
    "cloudflare-pages",
  );

  origin = nativePreviewApplicationOrigin(project);
  host = new URL(origin).hostname;

  vi.mocked(serveNativePreviewApplication)
    .mockImplementation(async () =>
      new Response("Preview access required.", {
        status: 401,
      }),
    );

  vi.mocked(admitNativePreviewApplication)
    .mockImplementation(async () =>
      new Response(null, { status: 303 }),
    );
});

afterEach(() => vi.unstubAllEnvs());

function rewrittenRequest(
  target: string,
  method = "GET",
) {
  const incoming = new NextRequest(
    origin + target,
    {
      method,
      headers: {
        host,
        "x-forwarded-host": host,
        "x-forwarded-proto": "https",
        "x-zoebuild-original-target": target,
      },
    },
  );

  const result = proxy(incoming);

  const rewrite = result.headers.get(
    "x-middleware-rewrite",
  );

  expect(rewrite).toBe(
    `${origin}/api/internal/build/application-preview/${project}`,
  );

  const headers = new Headers(incoming.headers);

  for (const [key, value] of result.headers) {
    const prefix = "x-middleware-request-";

    if (key.startsWith(prefix)) {
      headers.set(
        key.slice(prefix.length),
        value,
      );
    }
  }

  return new Request(rewrite!, {
    method,
    headers,
  });
}

describe("native preview proxy-to-route contract", () => {

  it("dispatches the Pages application root", async () => {
    const request = rewrittenRequest("/");

    const response = await GET(request, context);

    expect(response.status).toBe(401);

    expect(serveNativePreviewApplication)
      .toHaveBeenCalledWith(
        request, project, host, "/", "",
      );
  });

  it.each(["", "?q=", "?q", "?q=&import"])("preserves the original media search %s", async search => {
    const path = "/media/956008b3aa13d3d10ade53c8.jpg";
    const request = rewrittenRequest(path + search);
    await GET(request, context);
    expect(serveNativePreviewApplication).toHaveBeenCalledWith(request, project, host, path, search);
  });

  it("preserves exact Vite query flags", async () => {
    const request = rewrittenRequest(
      "/src/styles.css?url&import&t=7",
    );

    await GET(request, context);

    expect(serveNativePreviewApplication)
      .toHaveBeenCalledWith(
        request,
        project,
        host,
        "/src/styles.css",
        "?url&import&t=7",
      );
  });

  it("dispatches browser admission", async () => {
    const request = rewrittenRequest(
      "/.well-known/zoebuild/admit",
      "POST",
    );

    expect(
      (await POST(request, context)).status,
    ).toBe(303);

    expect(admitNativePreviewApplication)
      .toHaveBeenCalledWith(
        request, project, host,
      );

    expect(serveNativePreviewApplication)
      .not.toHaveBeenCalled();
  });

  it("rejects direct editor-host access", async () => {
    const request = rewrittenRequest("/");

    request.headers.set(
      "host", "build.zoeskoul.com",
    );

    request.headers.set(
      "x-forwarded-host", "build.zoeskoul.com",
    );

    expect(
      (await GET(request, context)).status,
    ).toBe(404);

    expect(serveNativePreviewApplication)
      .not.toHaveBeenCalled();
  });

  it("rejects cross-project routing", async () => {
    const request = rewrittenRequest("/");

    const wrongContext = {
      params: Promise.resolve({
        buildProjectId: "project_2",
      }),
    };

    expect(
      (await GET(request, wrongContext)).status,
    ).toBe(404);

    expect(serveNativePreviewApplication)
      .not.toHaveBeenCalled();
  });

  it("rejects forged project headers", async () => {
    const request = rewrittenRequest("/");

    request.headers.set(
      "x-zoebuild-native-preview-project",
      "project_2",
    );

    expect(
      (await GET(request, context)).status,
    ).toBe(404);

    expect(serveNativePreviewApplication)
      .not.toHaveBeenCalled();
  });

  it("rejects forged forwarded hosts", async () => {
    const request = rewrittenRequest("/");

    request.headers.set(
      "x-forwarded-host", "foreign.example.com",
    );

    expect(
      (await GET(request, context)).status,
    ).toBe(404);

    expect(serveNativePreviewApplication)
      .not.toHaveBeenCalled();
  });

});
