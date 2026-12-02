import { Hono } from 'hono';
import type { HealthResponse } from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { ServerConfig } from '../config.js';

const startedAtMs = Date.now();

export function createHealthRoutes(dbCtx: DatabaseContext, config: ServerConfig): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    const ping = dbCtx.db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    const payload: HealthResponse = {
      status: 'ok',
      version: config.version,
      uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
      database: {
        ready: ping?.ok === 1,
        journalMode: dbCtx.journalMode,
        schemaVersion: dbCtx.schemaVersion
      }
    };
    return c.json(payload);
  });

  return app;
}
