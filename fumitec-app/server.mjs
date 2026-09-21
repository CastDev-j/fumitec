import { attachRelay } from './server/relay.mjs';

process.env.PORT = process.env.PORT || '4321';
process.env.ASTRO_NODE_AUTOSTART = 'disabled';

const { startServer } = await import('./dist/server/entry.mjs');
const started = await startServer({ logger: undefined, cache: undefined });

attachRelay(started.server.server);

console.log(`\n  FumiTec app en http://localhost:${process.env.PORT}`);
console.log(`  Relay WebSocket en ws://localhost:${process.env.PORT}/ws\n`);