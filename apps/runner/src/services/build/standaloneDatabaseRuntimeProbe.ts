/** Executes only the approved driver and a fixed read-only query. The HTTP
 * worker runs this in the same Docker namespace and UID/GID as the app. */
import {DATABASE_PROBE_CONNECT_MS,DATABASE_PROBE_QUERY_MS,PUBLICATION_DATABASE_PROBE_CONNECT_MS} from "./publicationRuntimeAuthorityBudget.js";

export const STANDALONE_DATABASE_PROBE = String.raw`
const { createRequire } = require('node:module');
const socket = '/run/zoe-app-db';
async function main() {
  if (process.getuid() !== 1000 || process.getgid() !== 0) throw Error();
  const url = new URL(process.env.DATABASE_URL);
  const database = url.pathname.slice(1);
  if (url.protocol !== 'postgresql:' || url.hostname !== 'localhost' || url.port !== '5432' ||
      url.searchParams.get('host') !== socket || url.searchParams.get('sslmode') !== 'disable' ||
      !/^zb_[0-9a-f]{40}$/.test(database) || url.username !== database + '_r' ||
      !/^[0-9a-f]{64}$/.test(url.password)) throw Error();
  const { Client } = createRequire(require.resolve('@prisma/adapter-pg'))('pg');
  const client = new Client({host:socket,port:5432,database,user:url.username,
    password:url.password,ssl:false,
    connectionTimeoutMillis:process.argv[1] === 'publication' ? ${PUBLICATION_DATABASE_PROBE_CONNECT_MS} : ${DATABASE_PROBE_CONNECT_MS},
    query_timeout:${DATABASE_PROBE_QUERY_MS}});
  try {
    await client.connect();
    const result = await client.query(
      "SELECT current_database() = $1 AND current_user = $2 AND current_schema() = 'public' AS ok",
      [database,url.username]);
    if (result.rows.length !== 1 || result.rows[0].ok !== true) throw Error();
  } finally { await client.end(); }
}
main().catch(() => { process.exitCode = 1; });
`;
