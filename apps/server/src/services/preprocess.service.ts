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
import type { PhraseLexiconService } from './phrase-lexicon.service.js';
import {
  analyzeSentencesBatchWithAi,
  isPermanentAiError,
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

type ActiveRunState = 'running' | 'pausing' | 'cancelling' | 'restarting';

export class PreprocessService {
  private readonly listeners = new Set<SseListener>();
  private readonly sseClosers = new Set<() => void>();
  private readonly runStates = new Map<string, ActiveRunState>();
  private readonly jobAbortControllers = new Map<string, AbortController>();
  private runningPromises: Promise<void>[] = [];

  private readonly phraseLexiconService: PhraseLexiconService;

  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly settingsService: SettingsService,
    private readonly analysisService: AnalysisService,
    private readonly fetchImpl?: typeof fetch,
    phraseLexiconService?: PhraseLexiconService
  ) {
    this.phraseLexiconService =
      phraseLexiconService ?? analysisService.getPhraseLexiconService();
  }

  subscribe(listener: SseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  registerSseCloser(closer: () => void): () => void {
    this.sseClosers.add(closer);
    return () => {
      this.sseClosers.delete(closer);
    };
  }

  closeAllSseStreams(): void {
    for (const closer of [...this.sseClosers]) {
      try {
        closer();
      } catch {}
    }
    this.sseClosers.clear();
  }

  private emit(event: PreprocessSseEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {}
    }
  }

  notifyChapterUpdated(bookId: string, chapterIndex: number, analysisStatus: string): void {
    this.emit({
      type: 'chapter_updated',
      bookId,
      chapterIndex,
      analysisStatus
    });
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

  private listActiveJobsForBook(bookId: string): PreprocessJobSummary[] {
    const rows = this.dbCtx.db
      .prepare(
        `SELECT j.*, b.title AS book_title
         FROM preprocess_jobs j
         LEFT JOIN books b ON b.id = j.book_id
         WHERE j.book_id = ? AND j.status IN ('queued', 'running', 'paused')
         ORDER BY j.created_at DESC`
      )
      .all(bookId) as unknown as PreprocessJobRow[];

    return rows.map(mapJobRow);
  }

  enqueueJob(input: StartPreprocessInput): PreprocessJobSummary {
    const targetChapters = this.resolveTargetChapters(input);
    const existingForBook = this.listActiveJobsForBook(input.bookId);

    for (const active of existingForBook) {
      if (
        (active.status === 'queued' || active.status === 'running') &&
        meetsAnalysisLevel(active.mode, input.mode) &&
        targetChapters.every((ch) => active.targetChapters.includes(ch))
      ) {
        return active;
      }
      this.cancelJob(active.id);
    }

    const totalBookChapters = Number(
      (
        this.dbCtx.db
          .prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE book_id = ?')
          .get(input.bookId) as { cnt: number }
      ).cnt
    );

    const { totalInScope, alreadyDone } = this.loadPendingSentences(
      input.bookId,
      targetChapters,
      input.mode
    );

    const jobId = crypto.randomUUID();
    const initialStatus: PreprocessJobStatus =
      alreadyDone >= totalInScope ? 'done' : 'queued';
    const coversFullBook = targetChapters.length >= totalBookChapters;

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
             preprocess_status = CASE
               WHEN ? = 'done' AND ? = 1 THEN 'done'
               WHEN ? = 'done' THEN CASE WHEN preprocess_status = 'none' THEN 'partial' ELSE preprocess_status END
               ELSE 'queued'
             END,
             updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(input.mode, initialStatus, coversFullBook ? 1 : 0, initialStatus, input.bookId);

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

    if (this.runStates.has(jobId)) {
      this.runStates.set(jobId, 'pausing');
    }
    this.jobAbortControllers.get(jobId)?.abort();
    if (job.status === 'queued' || job.status === 'running') {
      this.updateJobRecord(jobId, { status: 'paused' });
    }
    return this.getJob(jobId);
  }

  resumeJob(jobId: string): PreprocessJobSummary | null {
    const job = this.getJob(jobId);
    if (!job) return null;

    if (job.status === 'paused' || job.status === 'failed') {
      this.updateJobRecord(jobId, { status: 'queued', errorMessage: null });
      if (this.runStates.has(jobId)) {
        this.runStates.set(jobId, 'restarting');
      } else {
        this.scheduleRunner(jobId);
      }
    }
    return this.getJob(jobId);
  }

  retryJob(jobId: string): PreprocessJobSummary | null {
    return this.resumeJob(jobId);
  }

  cancelJob(jobId: string): PreprocessJobSummary | null {
    const job = this.getJob(jobId);
    if (!job) return null;

    if (this.runStates.has(jobId)) {
      this.runStates.set(jobId, 'cancelling');
    }
    this.jobAbortControllers.get(jobId)?.abort();
    if (
      job.status === 'queued' ||
      job.status === 'paused' ||
      job.status === 'running' ||
      job.status === 'failed'
    ) {
      this.updateJobRecord(jobId, { status: 'cancelled' });
      const otherActive = this.dbCtx.db
        .prepare(
          `SELECT 1 FROM preprocess_jobs
           WHERE book_id = ? AND id != ? AND status IN ('queued', 'running')
           LIMIT 1`
        )
        .get(job.bookId, jobId);
      const hasOtherActive = Boolean(otherActive);

      const inFlightChapters = this.dbCtx.db
        .prepare(
          `SELECT id FROM chapters
           WHERE book_id = ? AND analysis_status IN ('processing', 'queued')
           ORDER BY chapter_index ASC`
        )
        .all(job.bookId) as Array<{ id: string }>;

      if (inFlightChapters.length > 0) {
        for (const ch of inFlightChapters) {
          this.analysisService.recomputeChapterAndBookStatus(ch.id, {
            skipBookStatus: hasOtherActive
          });
        }
      } else if (!hasOtherActive) {
        const firstChapter = this.dbCtx.db
          .prepare('SELECT id FROM chapters WHERE book_id = ? ORDER BY chapter_index ASC LIMIT 1')
          .get(job.bookId) as { id: string } | undefined;
        if (firstChapter) {
          this.analysisService.recomputeChapterAndBookStatus(firstChapter.id);
        }
      }
    }
    return this.getJob(jobId);
  }

  cancelJobsForBook(bookId: string): void {
    const jobs = this.listActiveJobsForBook(bookId);
    for (const j of jobs) {
      this.cancelJob(j.id);
    }
  }

  async pauseAllAndDrain(): Promise<void> {
    for (const jobId of this.runStates.keys()) {
      this.runStates.set(jobId, 'pausing');
      this.jobAbortControllers.get(jobId)?.abort();
    }
    await this.waitForIdle();
  }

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
    if (this.runStates.has(jobId)) return;
    this.runStates.set(jobId, 'running');
    const abortController = new AbortController();
    this.jobAbortControllers.set(jobId, abortController);

    const promise = this.runJob(jobId, abortController.signal)
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        try {
          this.updateJobRecord(jobId, { status: 'failed', errorMessage: msg });
        } catch {}
      })
      .finally(() => {
        const endState = this.runStates.get(jobId);
        this.runStates.delete(jobId);
        this.jobAbortControllers.delete(jobId);
        if (endState === 'restarting') {
          this.scheduleRunner(jobId);
        }
        this.runningPromises = this.runningPromises.filter((p) => p !== promise);
      });

    this.runningPromises.push(promise);
  }

  private async runJob(jobId: string, signal?: AbortSignal): Promise<void> {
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
      const chRows = this.dbCtx.db
        .prepare('SELECT id FROM chapters WHERE book_id = ?')
        .all(job.bookId) as Array<{ id: string }>;
      for (const ch of chRows) {
        this.analysisService.recomputeChapterAndBookStatus(ch.id);
      }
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
    const reasoningEffort = job.mode === 'deep' ? ai.strongReasoningEffort : ai.fastReasoningEffort;
    const effectiveTimeoutMs = Math.max(ai.timeoutMs || 60000, 60000);
    const concurrency = Math.max(1, Math.min(8, ai.concurrency || 3));
    let batchCursor = 0;
    let fatalError: string | null = null;
    let lastBatchError: string | null = null;
    let consecutiveFailures = 0;
    const MAX_CONSECUTIVE_FAILURES = 5;
    const touchedChapters = new Set<string>();

    const saveBatchResults = (
      chapterId: string,
      sentences: SentenceToAnalyze[],
      resultMap: Map<string, Awaited<ReturnType<typeof analyzeSentencesBatchWithAi>> extends Map<string, infer V> ? V : never>
    ): number => {
      let savedCount = 0;
      for (const sent of sentences) {
        const payload = resultMap.get(sent.id);
        if (payload) {
          this.analysisService.saveSentenceAnalysis(sent.id, payload, job.mode);
          savedCount++;
        }
      }
      if (savedCount > 0) {
        touchedChapters.add(chapterId);
        const chMeta = this.analysisService.recomputeChapterAndBookStatus(chapterId);
        if (chMeta) {
          this.emit({
            type: 'chapter_updated',
            bookId: chMeta.bookId,
            chapterIndex: chMeta.chapterIndex,
            analysisStatus: chMeta.chapterStatus
          });
        }
      }
      return savedCount;
    };

    const isContinuing = () => this.runStates.get(jobId) === 'running';

    const worker = async (): Promise<void> => {
      while (true) {
        if (fatalError || !isContinuing()) {
          return;
        }

        const idx = batchCursor++;
        if (idx >= batches.length) return;
        const batch = batches[idx];

        try {
          const skipKnownPhrases = this.phraseLexiconService.findKnownPhrasesForSentences(
            batch.sentences
          );
          const resultMap = await analyzeSentencesBatchWithAi({
            sentences: batch.sentences,
            mode: job.mode,
            baseUrl: ai.baseUrl,
            apiKey: ai.apiKey,
            model,
            reasoningEffort,
            timeoutMs: effectiveTimeoutMs,
            signal,
            fetchImpl: this.fetchImpl,
            skipKnownPhrases,
            extraSupplementMatcher: (tokens) =>
              this.phraseLexiconService.detectLexiconPhrasesInTokens(tokens)
          });

          const curState = this.runStates.get(jobId);
          if (curState === 'cancelling') {
            return;
          }

          const savedCount = saveBatchResults(batch.chapterId, batch.sentences, resultMap);
          if (savedCount > 0) {
            consecutiveFailures = 0;
          }

          processedUnits = this.loadPendingSentences(
            job.bookId,
            job.targetChapters,
            job.mode
          ).alreadyDone;
          if (curState === 'running' || curState === 'pausing') {
            this.updateJobRecord(jobId, {
              status: curState === 'pausing' ? 'paused' : 'running',
              processedUnits,
              totalUnits: totalInScope
            });
          }
        } catch (err) {
          if (!isContinuing() || signal?.aborted) {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          lastBatchError = msg;
          if (isPermanentAiError(err)) {
            fatalError = msg;
            return;
          }
          consecutiveFailures += 1;
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            fatalError = `连续 ${consecutiveFailures} 批请求失败，已自动暂停中断（最后错误：${msg}）`;
            return;
          }
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()));

    if (!fatalError && isContinuing()) {
      const afterFirstPass = this.loadPendingSentences(job.bookId, job.targetChapters, job.mode);
      const remainingCount = afterFirstPass.totalInScope - afterFirstPass.alreadyDone;
      if (remainingCount > 0 && remainingCount <= 24) {
        processedUnits = afterFirstPass.alreadyDone;
        for (const ch of afterFirstPass.pendingByChapter) {
          for (const sent of ch.sentences) {
            if (!isContinuing()) break;
            try {
              const skipKnownPhrases = this.phraseLexiconService.findKnownPhrasesForSentences([
                sent
              ]);
              const retryMap = await analyzeSentencesBatchWithAi({
                sentences: [sent],
                mode: job.mode,
                baseUrl: ai.baseUrl,
                apiKey: ai.apiKey,
                model,
                reasoningEffort,
                timeoutMs: effectiveTimeoutMs,
                signal,
                fetchImpl: this.fetchImpl,
                skipKnownPhrases,
                extraSupplementMatcher: (tokens) =>
                  this.phraseLexiconService.detectLexiconPhrasesInTokens(tokens)
              });
              if (!isContinuing()) break;
              const saved = saveBatchResults(ch.chapterId, [sent], retryMap);
              if (saved > 0) {
                processedUnits = this.loadPendingSentences(
                  job.bookId,
                  job.targetChapters,
                  job.mode
                ).alreadyDone;
                this.updateJobRecord(jobId, {
                  status: 'running',
                  processedUnits,
                  totalUnits: totalInScope
                });
              }
            } catch (err) {
              if (!isContinuing() || signal?.aborted) break;
              lastBatchError = err instanceof Error ? err.message : String(err);
            }
          }
        }
      }
    }

    const exitState = this.runStates.get(jobId);
    if (exitState === 'cancelling') {
      this.updateJobRecord(jobId, { status: 'cancelled', processedUnits });
      return;
    }

    if (exitState === 'restarting') {
      return;
    }

    for (const ch of pendingByChapter) {
      this.analysisService.recomputeChapterAndBookStatus(ch.chapterId);
    }

    if (exitState === 'pausing') {
      this.updateJobRecord(jobId, { status: 'paused', processedUnits });
      return;
    }

    const finalState = this.loadPendingSentences(job.bookId, job.targetChapters, job.mode);
    processedUnits = finalState.alreadyDone;
    const stillMissing = finalState.totalInScope - finalState.alreadyDone;

    if (fatalError || stillMissing > 0) {
      const detail =
        fatalError ||
        `已完成 ${processedUnits}/${totalInScope} 句，剩余 ${stillMissing} 句因接口波动未完成（点击重试仅补跑剩余句子）${
          lastBatchError ? `：${lastBatchError}` : ''
        }`;
      this.updateJobRecord(jobId, {
        status: 'failed',
        processedUnits,
        totalUnits: totalInScope,
        errorMessage: detail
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
