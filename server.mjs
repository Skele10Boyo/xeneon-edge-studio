import { createXeneonServer } from './src/server/api-server.mjs';

const srv = await createXeneonServer();
console.log(`Xeneon Sovereign running at ${srv.url}`);
console.log(`  Touch Cockpit (2560x720):  ${srv.url}/cockpit`);
console.log(`  Desktop Control Center:    ${srv.url}/control`);
console.log(`  Hardware mode:             ${srv.services.bridge.mode}`);
console.log('  Sonora Coexistence:        Active (port 3000 & Ctrl+Shift+G untouched)');

const shutdown = async () => {
  await srv.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
