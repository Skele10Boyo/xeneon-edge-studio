import { createXeneonServer } from './src/server/api-server.mjs';

let srv;
try {
  srv = await createXeneonServer();
} catch (err) {
  console.error(`Edge Studio could not start: ${err?.message || err}`);
  process.exit(1);
}
console.log(`Edge Studio running at ${srv.url}`);
console.log(`  Dashboard (2560x720):      ${srv.url}/cockpit`);
console.log(`  Control Center:            ${srv.url}/control`);
console.log(`  Hardware mode:             ${srv.services.bridge.mode}`);
console.log(`  Data folder:               ${srv.dataDir}`);
console.log('  Sonora coexistence:        Active (port 3000 & Ctrl+Shift+G untouched)');

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 3000).unref();
  srv.close().catch(() => {}).finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown);
