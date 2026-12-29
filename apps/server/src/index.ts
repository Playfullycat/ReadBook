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

const httpServer = server as unknown as {
  requestTimeout?: number;
  headersTimeout?: number;
};
if (typeof httpServer.requestTimeout === 'number') {
  httpServer.requestTimeout = 600000;
}
if (typeof httpServer.headersTimeout === 'number') {
  httpServer.headersTimeout = 605000;
}

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[ReadBook] Received ${signal}, shutting down gracefully...`);

  const forceTimer = setTimeout(() => {
    try {
      dbCtx.close();
    } catch {}
    process.exit(0);
  }, 5000);
  forceTimer.unref?.();

  const rawServer = server as unknown as {
    close: (cb: () => void) => void;
    closeIdleConnections?: () => void;
    closeAllConnections?: () => void;
  };
  const closePromise = new Promise<void>((resolve) => {
    rawServer.close(() => resolve());
  });
  rawServer.closeIdleConnections?.();

  services.backupService.stopScheduler();
  services.preprocessService.closeAllSseStreams();
  services.ttsService.cancelAllPrefetchJobs();
  await Promise.allSettled([
    services.backupService.waitForIdle(),
    services.preprocessService.pauseAllAndDrain(),
    services.ttsService.waitForPrefetchIdle()
  ]);

  rawServer.closeAllConnections?.();
  await Promise.race([
    closePromise,
    new Promise<void>((resolve) => setTimeout(resolve, 1000))
  ]);
  clearTimeout(forceTimer);
  try {
    dbCtx.close();
  } catch {}
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
