import { describe, expect, it } from "vitest";
import { initialGeneratedProjectTitle } from "./initialGeneratedProjectTitle";

const read = (siteSource: string, currentTitle = "New project", baseVersion = 0) =>
  initialGeneratedProjectTitle({siteSource, currentTitle, baseVersion});

describe("first verified generated project identity", () => {
  it.each(["Focusboard", "Maison Kreyòl", 'Studio "Blue"', "Café $&"])("reads literal identity %s", name => {
    expect(read(`export const site = { name: ${JSON.stringify(name)}, tagline: "Welcome" } as const;`)).toBe(name);
  });
  it("supports static typed and template literal declarations", () => {
    expect(read("export const site: Site = ({'name': `Maison Kreyòl`}) satisfies Site;")).toBe("Maison Kreyòl");
  });
  it("never overwrites a named project or renames on a later save", () => {
    const source = 'export const site = {name: "Focusboard"};';
    expect(read(source, "My personal name")).toBeUndefined();
    expect(read(source, "New project", 1)).toBeUndefined();
  });
  it.each([
    '', 'export const site = {name: "New project"}', 'export const site = {name: "My Website"}',
    'export const site = {name: ""}', 'export const site = {name: "A\\nB"}',
    'export const site = {name: makeName()}', 'export const site = {name: `A${name}`}',
    'export const site = {name: "A", ...other}', 'export const site = {name: "A", [key]: "B"}',
    'export const site = {name: "A", name: "B"}', 'const site = {name: "Private"}',
    'export const unrelated = {name: "Other"}', 'export const site = {name: "A"}; export const site = {name: "B"};',
    'export const site = {name: "'+ 'x'.repeat(101) +'"}',
  ])("declines ambiguous, dynamic or unsuitable identity: %s", source => {
    expect(read(source)).toBeUndefined();
  });
});
