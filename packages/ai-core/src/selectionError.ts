export class ZoeBuildPaidEditSelectionError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ZoeBuildPaidEditSelectionError";
  }
}
