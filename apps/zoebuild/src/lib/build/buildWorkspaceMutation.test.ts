import { describe, expect, it } from "vitest";

import {
  BuildWorkspaceMutationError,
  BUILD_SOURCE_WORKSPACE_POLICY,
  parseBuildWorkspaceMutation,
  replaceSelectedApplicationTextFile,
} from "./buildWorkspaceMutation";

function validWorkspace() {
  return {
    version: 2,
    language: "web",
    nodes: [
      {
        id: "src",
        kind: "folder",
        name: "src",
        parentId: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "app",
        kind: "file",
        name: "App.tsx",
        parentId: "src",
        content: "export default function App() { return null; }",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    openTabs: ["app"],
    activeFileId: "app",
    entryFileId: "app",
    stdin: "",
    expanded: ["src"],
    leftPct: 25,
  };
}

describe("ZoeBuild workspace mutation validation", () => {
  it("replaces text through canonical validation without changing file identity or unrelated nodes",()=>{
    const source=parseBuildWorkspaceMutation(validWorkspace());
    const next=replaceSelectedApplicationTextFile(source,"app",new TextEncoder().encode("export default () => null;"),2);
    expect(next.nodes[0]).toBe(source.nodes[0]);
    expect(next.nodes[1]).toMatchObject({id:"app",parentId:"src",name:"App.tsx",content:"export default () => null;",updatedAt:2});
    expect(source.nodes[1]).toMatchObject({content:"export default function App() { return null; }"});
    expect(next.activeFileId).toBe(source.activeFileId);
  });
  it("rejects stale selections, binary text and oversized replacements",()=>{
    const source=parseBuildWorkspaceMutation(validWorkspace());
    expect(()=>replaceSelectedApplicationTextFile(source,"src",new Uint8Array(),2)).toThrow();
    for(const bytes of [new Uint8Array([0xff]),new Uint8Array([0]),new Uint8Array(2*1024*1024+1)])
      expect(()=>replaceSelectedApplicationTextFile(source,"app",bytes,2)).toThrow();
  });
  it("accepts a normal source workspace", () => {
    expect(parseBuildWorkspaceMutation(validWorkspace())).toMatchObject({
      version: 2,
      language: "web",
      activeFileId: "app",
    });
  });

  it("rejects parent cycles before recursive shared validation", () => {
    const ws = validWorkspace();
    ws.nodes = [
      {
        id: "a",
        kind: "folder",
        name: "a",
        parentId: "b",
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "b",
        kind: "folder",
        name: "b",
        parentId: "a",
        createdAt: 1,
        updatedAt: 1,
      },
    ] as typeof ws.nodes;

    expect(() => parseBuildWorkspaceMutation(ws)).toThrow(
      BuildWorkspaceMutationError,
    );
  });

  it("rejects over-depth parent chains before recursive path construction in either order", () => {
    const ws = validWorkspace();
    const chain = Array.from({ length: BUILD_SOURCE_WORKSPACE_POLICY.maxDepth + 1 }, (_, i) => ({
      id: `folder-${i}`, kind: "folder", name: `f${i}`, parentId: i === 0 ? null : `folder-${i - 1}`,
      createdAt: 1, updatedAt: 1,
    }));
    for (const nodes of [chain, [...chain].reverse()]) {
      expect(() => parseBuildWorkspaceMutation({ ...ws, nodes })).toThrow(/max depth/i);
    }
  });

  it("rejects duplicate sibling paths and path traversal segments", () => {
    const duplicate = validWorkspace();
    duplicate.nodes.push({
      id: "app2",
      kind: "file",
      name: "app.tsx",
      parentId: "src",
      content: "",
      createdAt: 1,
      updatedAt: 1,
    });

    expect(() => parseBuildWorkspaceMutation(duplicate)).toThrow(
      /siblings may not share/i,
    );

    const traversal = validWorkspace();
    traversal.nodes[0] = {
      ...traversal.nodes[0],
      name: "..",
    };

    expect(() => parseBuildWorkspaceMutation(traversal)).toThrow(
      /unsafe workspace node name/i,
    );
  });

  it("rejects control directories such as .git", () => {
    const ws = validWorkspace();
    ws.nodes[0] = {
      ...ws.nodes[0],
      name: ".git",
    };

    expect(() => parseBuildWorkspaceMutation(ws)).toThrow(
      /control path is not allowed/i,
    );
  });
});
