import { createXeneonServer } from './src/server/api-server.mjs';

let srv;
try {
  srv = await createXeneonServer();
} catch (err) {
  console.error(`Edge Studio could not start: ${err?.message || err}`);
  process.exit(1);
}
console.log(`Edge Studio running at ${srv.url}`);
console.log(`  Touch Cockpit (2560x720):  ${srv.url}/cockpit`);
console.log(`  Desktop Control Center:    ${srv.url}/control`);
console.log(`  Hardware mode:             ${srv.services.bridge.mode}`);
console.log(`  Data folder:               ${srv.dataDir}`);
console.log('  Sonora Coexistence:        Active (port 3000 & Ctrl+Shift+G untouched)');

const shutdown = async () => {
  await srv.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
