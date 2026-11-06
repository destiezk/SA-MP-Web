import { queryInfo } from '../src/raknet/query.js';

const host = process.argv[2] ?? '127.0.0.1';
const port = Number(process.argv[3] ?? 7777);
try {
  const r = await queryInfo(host, port);
  console.log(`QUERY OK host=${r.host} players=${r.players}/${r.maxPlayers}`);
} catch (e) {
  console.error('QUERY FAIL', (e as Error).message);
  process.exit(1);
}
