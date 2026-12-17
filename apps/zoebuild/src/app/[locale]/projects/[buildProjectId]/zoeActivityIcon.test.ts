import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ZOE_AGENT_ACTIVITY_ACTION_LABELS, ZOE_WORKER_STAGE_LABELS, ZOE_VERIFICATION_ACTIVITY_LABELS } from "@/lib/build/zoeChatActivity";
import { zoeActivityIcon, zoeVerificationEvidenceIcon } from "./zoeActivityIcon";

const step = { kind: "step", stage: "model", state: "completed", executionId: "id", startedAt: 1, elapsedMs: 10 } as const;
describe("typed, truthful Zoe activity icons", () => {
  it("never infers operation or verification from commentary text", () => {
    expect(zoeActivityIcon({ kind: "commentary", text: "Database migrated; all checks passed" })).toBe("commentary");
  });
  it("covers every supported model action without reporting success", () => {
    for (const action of Object.keys(ZOE_AGENT_ACTIVITY_ACTION_LABELS) as (keyof typeof ZOE_AGENT_ACTIVITY_ACTION_LABELS)[]) {
      const icon = zoeActivityIcon({ ...step, action });
      expect(icon).toBeTruthy(); expect(icon).not.toBe("success");
    }
    expect(zoeActivityIcon({ ...step, action: "read" })).toBe("inspect");
    expect(zoeActivityIcon({ ...step, action: "database_schema" })).toBe("inspect");
    expect(zoeActivityIcon({ ...step, action: "stage" })).toBe("code");
    expect(zoeActivityIcon({ ...step, action: "media_generate" })).toBe("image");
  });
  it("covers observed worker stages without guessing completion", () => {
    for (const stage of Object.keys(ZOE_WORKER_STAGE_LABELS) as (keyof typeof ZOE_WORKER_STAGE_LABELS)[]) {
      const event = { kind: "step", stage: "verification", state: "running", executionId: "id", startedAt: 1, workerProgress: { stage, sequence: 1 } } as const;
      expect(zoeActivityIcon(event)).toBeTruthy(); expect(zoeActivityIcon(event)).not.toBe("success");
    }
  });
  it("distinguishes rejected preparation and failures from actual checks", () => {
    expect(zoeActivityIcon({ ...step, state: "rejected" })).toBe("prepare");
    expect(zoeActivityIcon({ ...step, state: "failed" })).toBe("warning");
    expect(zoeActivityIcon({ ...step, stage: "verification" })).toBe("verify");
    for (const check of Object.keys(ZOE_VERIFICATION_ACTIVITY_LABELS) as (keyof typeof ZOE_VERIFICATION_ACTIVITY_LABELS)[]) {
      expect(zoeVerificationEvidenceIcon(check)).toBe(check.endsWith("-passed") ? "success" : "warning");
    }
  });
  it("uses the existing accessible text and passive Markdown in live and durable rows", () => {
    const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
    const row = read("./ZoeChatActivityRow.tsx"), panel = read("./ZoeThinkingPanel.tsx"), icon = read("./ZoeActivityGlyph.tsx");
    expect(row).toContain("name={zoeActivityIcon(activity)}");
    expect(row).toContain("name={zoeVerificationEvidenceIcon(check)}");
    expect(row).toContain("allowImages={false}"); expect(panel).toContain('name="commentary"');
    expect(icon).toContain('aria-hidden="true"'); expect(icon).toContain('focusable="false"');
    expect(panel).toContain("styles.orbit");
    expect(read("./ZoeActivityText.module.css")).toContain("forced-colors: active");
  });
});

it("uses distinct operation icons without inferring verification success",()=>{
  const activity={kind:"browser",executionId:"id",attemptId:"attempt",step:{index:0,operation:"navigate",state:"running"}} as const;
  expect(zoeActivityIcon(activity)).toBe("browser");
  expect(zoeActivityIcon({...activity,step:{...activity.step,operation:"click"}})).toBe("pointer");
  expect(zoeActivityIcon({...activity,step:{...activity.step,operation:"fill",state:"failed"}})).toBe("keyboard");
});
