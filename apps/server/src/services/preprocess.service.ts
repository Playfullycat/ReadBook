import crypto from 'node:crypto';
import type {
  PreprocessJobStatus,
  PreprocessJobSummary,
  PreprocessMode,
  PreprocessSseEvent,
  StartPreprocessInput
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import type { SettingsService } from './settings.service.js';
import { AnalysisService, isAiReady } from './analysis.service.js';
import {
  analyzeSentencesBatchWithAi,
  meetsAnalysisLevel,
  type ActivePreprocessMode,
  type SentenceToAnalyze
} from '../lib/chunk-analyzer.js';

interface PreprocessJobRow {
  id: string;
  book_id: string;
  book_title?: string;
  target_chapters_json: string;
  mode: ActivePreprocessMode;
  status: PreprocessJobStatus;
  processed_units: number;
  total_units: number;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

type SseListener = (event: PreprocessSseEvent) => void;

const BATCH_BUDGETS: Record<ActivePreprocessMode, { maxSentences: number; maxTokens: number }> = {
  light: { maxSentences: 4, maxTokens: 90 },
  standard: { maxSentences: 3, maxTokens: 75 },
  deep: { maxSentences: 2, maxTokens: 60 }
};

function buildAdaptiveBatches(
  sentences: SentenceToAnalyze[],
  mode: ActivePreprocessMode
): SentenceToAnalyze[][] {
  const budget = BATCH_BUDGETS[mode];
  const batches: SentenceToAnalyze[][] = [];
  let current: SentenceToAnalyze[] = [];
  let currentTokens = 0;

  for (const sent of sentences) {
    const len = Math.max(1, sent.tokens.length);
    if (
      current.length > 0 &&
      (current.length >= budget.maxSentences || currentTokens + len > budget.maxTokens)
    ) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(sent);
    currentTokens += len;
  }

  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function mapJobRow(row: PreprocessJobRow): PreprocessJobSummary {
  let targetChapters: number[] = [];
  try {
    targetChapters = JSON.parse(row.target_chapters_json) as number[];
  } catch {
    targetChapters = [];
  }
  const processedUnits = Number(row.processed_units);
  const totalUnits = Number(row.total_units);
  const progressPct =
    totalUnits > 0 ? Math.min(100, Math.round((processedUnits / totalUnits) * 100)) : row.status === 'done' ? 100 : 0;

  return {
    id: row.id,
    bookId: row.book_id,
    bookTitle: row.book_title,
    targetChapters,
    mode: row.mode,
    status: row.status,
    processedUnits,
    totalUnits,
    progressPct,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export class PreprocessService {
  private readonly listeners = new Set<SseListener>();
  private readonly activeJobIds = new Set<string>();
  private readonly pauseRequests = new Set<string>();
  private readonly cancelRequests = new Set<string>();
  private runningPromises: Promise<void>[] = [];

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly settingsService: SettingsService,
    private readonly analysisService: AnalysisService,
    private readonly fetchImpl?: typeof fetch
  ) {}

  subscribe(listener: SseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: PreprocessSseEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore disconnected listeners
      }
    }
  }

  listJobs(bookId?: string): PreprocessJobSummary[] {
    const sql = bookId
      ? `SELECT j.*, b.title AS book_title
         FROM preprocess_jobs j
         LEFT JOIN books b ON b.id = j.book_id
         WHERE j.book_id = ?
         ORDER BY j.created_at DESC
         LIMIT 50`
      : `SELECT j.*, b.title AS book_title
         FROM preprocess_jobs j
         LEFT JOIN books b ON b.id = j.book_id
         ORDER BY j.created_at DESC
         LIMIT 50`;

    const rows = (bookId
      ? this.dbCtx.db.prepare(sql).all(bookId)
      : this.dbCtx.db.prepare(sql).all()) as unknown as PreprocessJobRow[];

    return rows.map(mapJobRow);
  }

  getJob(jobId: string): PreprocessJobSummary | null {
    const row = this.dbCtx.db
      .prepare(
        `SELECT j.*, b.title AS book_title
         FROM preprocess_jobs j
         LEFT JOIN books b ON b.id = j.book_id
         WHERE j.id = ?`
      )
      .get(jobId) as unknown as PreprocessJobRow | undefined;

    return row ? mapJobRow(row) : null;
  }

  private resolveTargetChapters(input: StartPreprocessInput): number[] {
    const rows = this.dbCtx.db
      .prepare('SELECT chapter_index FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC')
      .all(input.bookId) as Array<{ chapter_index: number }>;

    const allIndices = rows.map((r) => Number(r.chapter_index));
    if (allIndices.length === 0) {
      throw new Error('该书籍没有可预处理的章节');
    }

    if (input.scope === 'first_n') {
      return allIndices.slice(0, Math.max(1, input.firstN ?? 3));
    }

    if (input.scope === 'chapters' && input.chapterIndices && input.chapterIndices.length > 0) {
      const allowed = new Set(allIndices);
      const filtered = Array.from(new Set(input.chapterIndices)).filter((idx) => allowed.has(idx));
      if (filtered.length > 0) return filtered.sort((a, b) => a - b);
    }

    return allIndices;
  }

  private loadPendingSentences(
    bookId: string,
    chapterIndices: number[],
    mode: ActivePreprocessMode
  ): {
    totalInScope: number;
    alreadyDone: number;
    pendingByChapter: Array<{
      chapterId: string;
      chapterIndex: number;
      sentences: SentenceToAnalyze[];
    }>;
  } {
    const placeholders = chapterIndices.map(() => '?').join(',');
    const chapters = this.dbCtx.db
      .prepare(
        `SELECT id, chapter_index
         FROM chapters
         WHERE book_id = ? AND chapter_index IN (${placeholders})
         ORDER BY chapter_index ASC`
      )
      .all(bookId, ...chapterIndices) as Array<{ id: string; chapter_index: number }>;

    let totalInScope = 0;
    let alreadyDone = 0;
    const pendingByChapter: Array<{
      chapterId: string;
      chapterIndex: number;
      sentences: SentenceToAnalyze[];
    }> = [];

    for (const ch of chapters) {
      const rows = this.dbCtx.db
        .prepare(
          `SELECT id, text, tokens_json, analyzed_level
           FROM sentences
           WHERE chapter_id = ?
           ORDER BY paragraph_index ASC, sentence_index ASC`
        )
        .all(ch.id) as Array<{
        id: string;
        text: string;
        tokens_json: string;
        analyzed_level: PreprocessMode;
      }>;

      totalInScope += rows.length;
      const pending: SentenceToAnalyze[] = [];
      for (const r of rows) {
        if (meetsAnalysisLevel(r.analyzed_level, mode)) {
          alreadyDone++;
        } else {
          let tokens: string[] = [];
          try {
            tokens = JSON.parse(r.tokens_json) as string[];
          } catch {
            tokens = [];
          }
          pending.push({ id: r.id, text: r.text, tokens });
        }
      }

      if (pending.length > 0) {
        pendingByChapter.push({
          chapterId: ch.id,
          chapterIndex: Number(ch.chapter_index),
          sentences: pending
        });
      }
    }

    return { totalInScope, alreadyDone, pendingByChapter };
  }

  enqueueJob(input: StartPreprocessInput): PreprocessJobSummary {
    const targetChapters = this.resolveTargetChapters(input);
    const { totalInScope, alreadyDone } = this.loadPendingSentences(
      input.bookId,
      targetChapters,
      input.mode
    );

    const jobId = crypto.randomUUID();
    const initialStatus: PreprocessJobStatus =
      alreadyDone >= totalInScope ? 'done' : 'queued';

    this.dbCtx.db
      .prepare(
        `INSERT INTO preprocess_jobs (
           id, book_id, target_chapters_json, mode, status,
           processed_units, total_units, error_message
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(
        jobId,
        input.bookId,
        JSON.stringify(targetChapters),
        input.mode,
        initialStatus,
        alreadyDone,
        totalInScope
      );

    this.dbCtx.db
      .prepare(
        `UPDATE books
         SET preprocess_mode = ?,
             preprocess_status = CASE WHEN ? = 'done' THEN 'done' ELSE 'queued' END,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(input.mode, initialStatus, input.bookId);

    const job = this.getJob(jobId)!;
    this.emit({ type: 'job_updated', job });

    if (initialStatus === 'queued') {
      this.scheduleRunner(jobId);
    }

    return job;
  }

  pauseJob(jobId: string): PreprocessJobSummary | null {
    const job = this.getJob(jobId);
    if (!job) return null;

    if (job.status === 'running') {
      this.pauseRequests.add(jobId);
    }
    if (job.status === 'queued' || job.status === 'running') {
      this.updateJobRecord(jobId, { status: 'paused' });
    }
    return this.getJob(jobId);
  }

  resumeJob(jobId: string): PreprocessJobSummary | null {
    const job = this.getJob(jobId);
    if (!job) return null;

    if (job.status === 'paused' || job.status === 'failed') {
      this.pauseRequests.delete(jobId);
      this.cancelRequests.delete(jobId);
      this.updateJobRecord(jobId, { status: 'queued', errorMessage: null });
      this.scheduleRunner(jobId);
    }
    return this.getJob(jobId);
  }

  retryJob(jobId: string): PreprocessJobSummary | null {
    return this.resumeJob(jobId);
  }

  cancelJob(jobId: string): PreprocessJobSummary | null {
    const job = this.getJob(jobId);
    if (!job) return null;

    this.cancelRequests.add(jobId);
    this.pauseRequests.delete(jobId);
    if (job.status === 'queued' || job.status === 'paused' || job.status === 'running') {
      this.updateJobRecord(jobId, { status: 'cancelled' });
    }
    return this.getJob(jobId);
  }

  /**
   * Automatically resumes any jobs that were queued or interrupted before server restart.
   */
  resumeInterruptedJobs(): number {
    const rows = this.dbCtx.db
      .prepare(
        `SELECT id FROM preprocess_jobs
         WHERE status IN ('queued', 'running')
         ORDER BY created_at ASC`
      )
      .all() as Array<{ id: string }>;

    for (const r of rows) {
      this.scheduleRunner(r.id);
    }
    return rows.length;
  }

  async waitForIdle(): Promise<void> {
    while (this.runningPromises.length > 0) {
      const pending = [...this.runningPromises];
      await Promise.allSettled(pending);
    }
  }

  private updateJobRecord(
    jobId: string,
    patch: {
      status?: PreprocessJobStatus;
      processedUnits?: number;
      totalUnits?: number;
      errorMessage?: string | null;
    }
  ): PreprocessJobSummary | null {
    const current = this.getJob(jobId);
    if (!current) return null;

    const nextStatus = patch.status ?? current.status;
    const nextProcessed = patch.processedUnits ?? current.processedUnits;
    const nextTotal = patch.totalUnits ?? current.totalUnits;
    const nextError =
      patch.errorMessage !== undefined ? patch.errorMessage : current.errorMessage;

    this.dbCtx.db
      .prepare(
        `UPDATE preprocess_jobs
         SET status = ?,
             processed_units = ?,
             total_units = ?,
             error_message = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(nextStatus, nextProcessed, nextTotal, nextError, jobId);

    const updated = this.getJob(jobId);
    if (updated) {
      this.emit({ type: 'job_updated', job: updated });
    }
    return updated;
  }

  private scheduleRunner(jobId: string): void {
    if (this.activeJobIds.has(jobId)) return;
    this.activeJobIds.add(jobId);

    const promise = this.runJob(jobId).finally(() => {
      this.activeJobIds.delete(jobId);
      this.runningPromises = this.runningPromises.filter((p) => p !== promise);
    });

    this.runningPromises.push(promise);
  }

  private async runJob(jobId: string): Promise<void> {
    const job = this.getJob(jobId);
    if (!job || job.status === 'cancelled' || job.status === 'paused' || job.status === 'done') {
      return;
    }

    const ai = this.settingsService.getAiRuntimeConfig();
    if (!isAiReady(ai)) {
      this.updateJobRecord(jobId, {
        status: 'failed',
        errorMessage: '未配置 AI API Key，请前往「系统设置」填写后点击重试'
      });
      this.dbCtx.db
        .prepare(`UPDATE books SET preprocess_status = 'failed', updated_at = datetime('now') WHERE id = ?`)
        .run(job.bookId);
      return;
    }

    const { totalInScope, alreadyDone, pendingByChapter } = this.loadPendingSentences(
      job.bookId,
      job.targetChapters,
      job.mode
    );

    if (pendingByChapter.length === 0) {
      this.updateJobRecord(jobId, {
        status: 'done',
        processedUnits: totalInScope,
        totalUnits: totalInScope,
        errorMessage: null
      });
      return;
    }

    let processedUnits = alreadyDone;
    this.updateJobRecord(jobId, {
      status: 'running',
      processedUnits,
      totalUnits: totalInScope,
      errorMessage: null
    });

    this.dbCtx.db
      .prepare(`UPDATE books SET preprocess_status = 'processing', updated_at = datetime('now') WHERE id = ?`)
      .run(job.bookId);

    // Flatten into chapter-scoped adaptive word-budget batches to prevent long-sentence timeouts
    const batches: Array<{
      chapterId: string;
      chapterIndex: number;
      sentences: SentenceToAnalyze[];
    }> = [];

    for (const ch of pendingByChapter) {
      this.dbCtx.db
        .prepare(`UPDATE chapters SET analysis_status = 'processing', updated_at = datetime('now') WHERE id = ?`)
        .run(ch.chapterId);

      for (const chunked of buildAdaptiveBatches(ch.sentences, job.mode)) {
        batches.push({
          chapterId: ch.chapterId,
          chapterIndex: ch.chapterIndex,
          sentences: chunked
        });
      }
    }

    const model = job.mode === 'deep' ? ai.strongModel : ai.fastModel;
    const concurrency = Math.max(1, Math.min(8, ai.concurrency || 3));
    let batchCursor = 0;
    let fatalError: string | null = null;
    const touchedChapters = new Set<string>();

    const worker = async (): Promise<void> => {
      while (true) {
        if (fatalError || this.pauseRequests.has(jobId) || this.cancelRequests.has(jobId)) {
          return;
        }

        const idx = batchCursor++;
        if (idx >= batches.length) return;
        const batch = batches[idx];

        try {
          const resultMap = await analyzeSentencesBatchWithAi({
            sentences: batch.sentences,
            mode: job.mode,
            baseUrl: ai.baseUrl,
            apiKey: ai.apiKey,
            model,
            timeoutMs: ai.timeoutMs,
            fetchImpl: this.fetchImpl
          });

          if (this.cancelRequests.has(jobId)) {
            return;
          }

          let savedCount = 0;
          for (const sent of batch.sentences) {
            const payload = resultMap.get(sent.id);
            if (payload) {
              this.analysisService.saveSentenceAnalysis(sent.id, payload, job.mode);
              savedCount++;
            }
          }

          touchedChapters.add(batch.chapterId);
          const chMeta = this.analysisService.recomputeChapterAndBookStatus(batch.chapterId);
          if (chMeta) {
            this.emit({
              type: 'chapter_updated',
              bookId: chMeta.bookId,
              chapterIndex: chMeta.chapterIndex,
              analysisStatus: chMeta.chapterStatus
            });
          }

          processedUnits += savedCount;
          this.updateJobRecord(jobId, {
            status: this.pauseRequests.has(jobId) ? 'paused' : 'running',
            processedUnits,
            totalUnits: totalInScope
          });
        } catch (err) {
          fatalError = err instanceof Error ? err.message : String(err);
          return;
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()));

    // Refresh chapter statuses for any chapters left in 'processing'
    for (const ch of pendingByChapter) {
      if (!touchedChapters.has(ch.chapterId)) {
        this.analysisService.recomputeChapterAndBookStatus(ch.chapterId);
      }
    }

    if (this.cancelRequests.has(jobId)) {
      this.cancelRequests.delete(jobId);
      this.updateJobRecord(jobId, { status: 'cancelled', processedUnits });
      return;
    }

    if (this.pauseRequests.has(jobId)) {
      this.pauseRequests.delete(jobId);
      this.updateJobRecord(jobId, { status: 'paused', processedUnits });
      return;
    }

    if (fatalError) {
      this.updateJobRecord(jobId, {
        status: 'failed',
        processedUnits,
        errorMessage: fatalError
      });
      this.dbCtx.db
        .prepare(
          `UPDATE books SET preprocess_status = CASE WHEN ? > 0 THEN 'partial' ELSE 'failed' END, updated_at = datetime('now') WHERE id = ?`
        )
        .run(processedUnits, job.bookId);
      return;
    }

    this.updateJobRecord(jobId, {
      status: 'done',
      processedUnits: totalInScope,
      totalUnits: totalInScope,
      errorMessage: null
    });
  }
}
