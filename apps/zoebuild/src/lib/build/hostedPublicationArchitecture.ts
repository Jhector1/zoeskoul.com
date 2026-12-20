import {REGISTERED_FULLSTACK_MANIFEST} from "@zoeskoul/build-preparation";

/** Use the exact admitted saved source at every publication phase.
 * A stale planning specification cannot downgrade registered database source.
 * Positive evidence selects the existing isolated database verification lane;
 * that lane still independently verifies migration history and allocation.
 */
export function hostedPublicationRequiresDatabase(
 declared:boolean,
 files:readonly Readonly<{path:string;content:string}>[],
):boolean {
 return declared===true||files.some(f=>f.path==="prisma.config.ts"||f.path.startsWith("prisma/")||
  f.path==="package.json"&&f.content===REGISTERED_FULLSTACK_MANIFEST);
}
