import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serveStatic } from '@hono/node-server/serve-static';
import type { ServerConfig } from './config.js';
import type { DatabaseContext } from './db/index.js';
import { SettingsService } from './services/settings.service.js';
import { BookService } from './services/book.service.js';
import { AnalysisService } from './services/analysis.service.js';
import { PhraseLexiconService } from './services/phrase-lexicon.service.js';
import { WordRootsService } from './services/word-roots.service.js';
import { PreprocessService } from './services/preprocess.service.js';
import { VocabService } from './services/vocab.service.js';
import { TrainingService } from './services/training.service.js';
import { StudioService } from './services/studio.service.js';
import { BackupService } from './services/backup.service.js';
import { TtsService } from './services/tts.service.js';
import { createAuthMiddleware } from './middleware/auth.middleware.js';
import {
  createRateLimitMiddleware,
  securityHeadersMiddleware
} from './middleware/security.middleware.js';
import { createHealthRoutes } from './routes/health.routes.js';
import { createAuthRoutes } from './routes/auth.routes.js';
import { createSettingsRoutes } from './routes/settings.routes.js';
import { createBooksRoutes } from './routes/books.routes.js';
import { createPreprocessRoutes } from './routes/preprocess.routes.js';
import { createAnalysisRoutes } from './routes/analysis.routes.js';
import { createVocabRoutes } from './routes/vocab.routes.js';
import { createTrainingRoutes } from './routes/training.routes.js';
import { createStudioRoutes } from './routes/studio.routes.js';
import { createBackupRoutes } from './routes/backup.routes.js';
import { createTtsRoutes } from './routes/tts.routes.js';

export interface AppDependencies {
  config: ServerConfig;
  dbCtx: DatabaseContext;
  fetchImpl?: typeof fetch;
  autoResumeJobs?: boolean;
  startSchedulers?: boolean;
}

export interface CreatedApp {
  app: Hono;
  services: {
    settingsService: SettingsService;
    bookService: BookService;
    phraseLexiconService: PhraseLexiconService;
    wordRootsService: WordRootsService;
    analysisService: AnalysisService;
    preprocessService: PreprocessService;
    vocabService: VocabService;
    trainingService: TrainingService;
    studioService: StudioService;
    backupService: BackupService;
    ttsService: TtsService;
  };
}

export function createAppWithServices({
  config,
  dbCtx,
  fetchImpl,
  autoResumeJobs = false,
  startSchedulers = false
}: AppDependencies): CreatedApp {
  const app = new Hono();
  const settingsService = new SettingsService(dbCtx, config);
  const bookService = new BookService(dbCtx, config);
  const phraseLexiconService = new PhraseLexiconService(dbCtx);
  const wordRootsService = new WordRootsService(dbCtx, settingsService, fetchImpl);
  const analysisService = new AnalysisService(
    dbCtx,
    settingsService,
    fetchImpl,
    phraseLexiconService,
    wordRootsService
  );
  const preprocessService = new PreprocessService(
    dbCtx,
    settingsService,
    analysisService,
    fetchImpl,
    phraseLexiconService
  );
  const vocabService = new VocabService(dbCtx);
  const trainingService = new TrainingService(
    dbCtx,
    settingsService,
    bookService,
    analysisService,
    vocabService,
    fetchImpl
  );
  const ttsService = new TtsService(settingsService, config, fetchImpl, dbCtx);
  const studioService = new StudioService(
    dbCtx,
    settingsService,
    bookService,
    analysisService,
    vocabService,
    fetchImpl,
    phraseLexiconService,
    ttsService,
    preprocessService
  );
  const backupService = new BackupService(dbCtx, config, fetchImpl, preprocessService);

  app.use('*', securityHeadersMiddleware());

  if (config.allowedOrigins.length > 0) {
    const allowSet = new Set(config.allowedOrigins);
    app.use(
      '/api/*',
      cors({
        origin: (origin) => (origin && allowSet.has(origin) ? origin : null),
        credentials: true
      })
    );
  }

  app.use(
    '/api/auth/login',
    createRateLimitMiddleware({
      windowMs: 10 * 60 * 1000,
      maxRequests: 20,
      trustProxy: config.trustProxy,
      message: '登录尝试过于频繁，请 10 分钟后再试'
    })
  );

  app.use('/api/*', createAuthMiddleware(config, settingsService));

  app.route('/api/health', createHealthRoutes(dbCtx, config));
  app.route('/api/auth', createAuthRoutes(config, settingsService));
  app.route('/api/settings', createSettingsRoutes(config, settingsService, fetchImpl));
  app.route('/api/books', createBooksRoutes(bookService, preprocessService));
  app.route('/api/preprocess', createPreprocessRoutes(preprocessService));
  app.route('/api/analysis', createAnalysisRoutes(analysisService, preprocessService));
  app.route('/api/vocab', createVocabRoutes(vocabService));
  app.route('/api/training', createTrainingRoutes(trainingService));
  app.route('/api/studio', createStudioRoutes(studioService, settingsService));
  app.route('/api/backups', createBackupRoutes(backupService));
  app.route('/api/tts', createTtsRoutes(ttsService));

  app.all('/api/*', (c) => c.json({ error: 'API endpoint not found' }, 404));

  if (fs.existsSync(config.webDistDir)) {
    const relativeRoot = path.relative(process.cwd(), config.webDistDir) || '.';
    app.get('/manifest.webmanifest', (c) => {
      const manifestPath = path.join(config.webDistDir, 'manifest.webmanifest');
      if (fs.existsSync(manifestPath)) {
        c.header('Content-Type', 'application/manifest+json; charset=utf-8');
        c.header('Cache-Control', 'no-cache');
        return c.body(fs.readFileSync(manifestPath, 'utf8'));
      }
      return c.notFound();
    });
    app.get('/sw.js', (c) => {
      const swPath = path.join(config.webDistDir, 'sw.js');
      if (fs.existsSync(swPath)) {
        c.header('Content-Type', 'application/javascript; charset=utf-8');
        c.header('Cache-Control', 'no-cache');
        c.header('Service-Worker-Allowed', '/');
        return c.body(fs.readFileSync(swPath, 'utf8'));
      }
      return c.notFound();
    });
    app.use('/assets/*', async (c, next) => {
      await next();
      if (c.res.status === 200) {
        c.header('Cache-Control', 'public, max-age=31536000, immutable');
      }
    });
    app.use('/*', serveStatic({ root: relativeRoot }));
    app.all('/assets/*', (c) => c.notFound());
    app.get('*', (c) => {
      const indexHtmlPath = path.join(config.webDistDir, 'index.html');
      if (fs.existsSync(indexHtmlPath)) {
        c.header('Cache-Control', 'no-cache');
        return c.html(fs.readFileSync(indexHtmlPath, 'utf8'));
      }
      return c.text('Frontend build not found', 404);
    });
  }

  app.onError((err, c) => {
    console.error('[ReadBook Server Error]', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  if (autoResumeJobs) {
    const resumed = preprocessService.resumeInterruptedJobs();
    if (resumed > 0) {
      console.log(`[ReadBook] Resumed ${resumed} interrupted preprocess job(s)`);
    }
  }

  if (startSchedulers) {
    backupService.reloadScheduler();
  }

  return {
    app,
    services: {
      settingsService,
      bookService,
      phraseLexiconService,
      wordRootsService,
      analysisService,
      preprocessService,
      vocabService,
      trainingService,
      studioService,
      backupService,
      ttsService
    }
  };
}

export function createApp(deps: AppDependencies): Hono {
  return createAppWithServices(deps).app;
}
