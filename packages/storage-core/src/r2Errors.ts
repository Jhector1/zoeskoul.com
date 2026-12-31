export class BuildMediaR2Error extends Error {
  readonly code: string;
  readonly status: number | null;
  constructor(code: string, status: number | null = null) {
    super(code);
    this.code = code;
    this.status = status;
    this.name = "BuildMediaR2Error";
  }
}

export function refuse(code: string): never { throw new BuildMediaR2Error(code); }
