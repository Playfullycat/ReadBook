import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import { createDatabase } from './db/index.js';
import { createAppWithServices } from './app.js';

const config = loadConfig();
const dbCtx = createDatabase(config.dbPath);
const { app, services } = createAppWithServices({
  config,
  dbCtx,
  autoResumeJobs: true,
  startSchedulers: true
});

const server = serve(
  {
    fetch: app.fetch,
    port: config.port,
    hostname: config.host
  },
  (info) => {
    console.log(
      `[ReadBook] Server listening on http://${info.address}:${info.port} (SQLite: ${dbCtx.journalMode}, schema v${dbCtx.schemaVersion})`
    );
  }
);

function shutdown(signal: string) {
  console.log(`[ReadBook] Received ${signal}, shutting down gracefully...`);
  services.backupService.stopScheduler();
  server.close(() => {
    dbCtx.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
