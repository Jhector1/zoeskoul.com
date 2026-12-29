import { need } from "./provider";
export type Input = Record<string, unknown>;
export const str = (s: unknown, max: number) => {
  need(typeof s === "string" && s.length <= max && !s.includes("\0"));
  return s;
};
export const header = (s: unknown, max = 512) => {
  const v = str(s, max);
  need(!/[\r\n]/.test(v));
  return v;
};
export const id = (s: unknown) => {
  const v = str(s, 128);
  need(/^[a-f0-9-]{36,64}$/.test(v));
  return v;
};
