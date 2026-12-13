import { Hono } from 'hono';
import type { HealthResponse } from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { ServerConfig } from '../config.js';

const startedAtMs = Date.now();

export function createHealthRoutes(dbCtx: DatabaseContext, config: ServerConfig): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    let ready = false;
    try {
      const ping = dbCtx.db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
      ready = ping?.ok === 1;
    } catch {
      ready = false;
    }
    const payload: HealthResponse = {
      status: ready ? 'ok' : 'degraded',
      version: config.version,
      uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
      timestamp: new Date().toISOString(),
      database: {
        ready,
        journalMode: dbCtx.journalMode,
        schemaVersion: dbCtx.schemaVersion
      }
    };
    return c.json(payload, ready ? 200 : 503);
  });

  return app;
}
