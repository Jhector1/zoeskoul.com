declare module "html-to-text" {
  export function convert(
    source: string,
    options: {
      wordwrap: false;
      limits: { maxInputLength: number; maxDepth: number; maxChildNodes: number };
      selectors: Array<{ selector: string; format: "skip" }>;
    },
  ): string;
}
