import type {
  AiModelsFetchRequestInput,
  AiModelsListResult,
  AiSettingsUpdateInput,
  AiTestRequestInput,
  AiTestResult,
  AnalyzeSentenceInput,
  AppSettingsPublic,
  AuthStatusResponse,
  BackupConfigUpdateInput,
  BackupRecordItem,
  BackupRestoreResult,
  BackupSettingsPublic,
  BackupStatusResponse,
  BookDetail,
  BookSummary,
  ChapterContent,
  ChapterTtsStatusResponse,
  ChapterWebImportInput,
  ChapterWebImportResponse,
  ChapterWebPromptInput,
  ChapterWebPromptResponse,
  ChunkCritiqueResponse,
  CompleteTrainingSessionInput,
  ContinueNovelInput,
  CreateNovelInput,
  CreateVocabItemInput,
  DailyTrainingOverview,
  EvaluateSlashPracticeInput,
  GenerateArticleInput,
  HealthResponse,
  ImportBookResult,
  ImportTextInput,
  PasswordUpdateInput,
  PhraseLookupInput,
  PhraseLookupResponse,
  PreprocessJobSummary,
  PreprocessMode,
  PreprocessScope,
  ReaderSettings,
  RemoteBackupFile,
  RemoteRestoreInput,
  RemoteTestResult,
  SentenceAnalysisResponse,
  SentenceRecord,
  StartPreprocessInput,
  StudioWebImportInput,
  StudioWebImportResponse,
  StudioWebPromptResponse,
  StudioWebTaskInput,
  TrainingSessionRecord,
  FishVoiceListRequestInput,
  FishVoiceListResponse,
  TtsCacheStats,
  TtsPrefetchJobSummary,
  TtsSpeakRequestInput,
  TtsSettingsUpdateInput,
  TtsTestRequestInput,
  TtsTestResult,
  UpdateBookInput,
  UpdateVocabItemInput,
  VocabAssessmentItem,
  VocabAssessmentResult,
  VocabAssessmentSubmitInput,
  VocabItemKind,
  VocabItemRecord,
  VocabListResponse,
  VocabProfile,
  VocabStats,
  WordRootLookupInput,
  WordRootsInfo,
  WorkoutPlan
} from '@readbook/shared';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string
  ) {
    super(message);
  }
}

let unauthorizedListener: (() => void) | null = null;

export function registerUnauthorizedHandler(listener: () => void): void {
  unauthorizedListener = listener;
}

function notifyIfUnauthorized(status: number, url: string): void {
  if (status === 401 && !url.startsWith('/api/auth/')) {
    unauthorizedListener?.();
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const isFormData = init?.body instanceof FormData;
  const headers: Record<string, string> = isFormData
    ? {}
    : { 'Content-Type': 'application/json' };

  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...headers,
      ...(init?.headers as Record<string, string> | undefined)
    }
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    notifyIfUnauthorized(res.status, url);
    const message =
      (data as { error?: string }).error || `请求失败 (HTTP ${res.status})`;
    const code = (data as { code?: string }).code;
    throw new ApiError(message, res.status, code);
  }
  return data as T;
}

export const api = {
  getHealth: () => request<HealthResponse>('/api/health'),

  getAuthStatus: () => request<AuthStatusResponse>('/api/auth/status'),
  login: (password: string) =>
    request<{ ok: boolean; authenticated: boolean }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password })
    }),
  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST'
    }),

  getSettings: () => request<AppSettingsPublic>('/api/settings'),
  updateAiSettings: (input: AiSettingsUpdateInput) =>
    request<AppSettingsPublic>('/api/settings/ai', {
      method: 'PUT',
      body: JSON.stringify(input)
    }),
  testAiConnection: async (input: AiTestRequestInput): Promise<AiTestResult> => {
    const res = await fetch('/api/settings/test-ai', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    if (res.status === 401) {
      notifyIfUnauthorized(401, '/api/settings/test-ai');
      return { ok: false, model: input.model || '', latencyMs: 0, error: '登录会话已过期，请重新登录' };
    }
    const data = await res.json().catch(() => ({ ok: false, model: input.model || '', latencyMs: 0, error: `HTTP ${res.status}` }));
    return data as AiTestResult;
  },
  fetchAiModels: async (input: AiModelsFetchRequestInput): Promise<AiModelsListResult> => {
    const res = await fetch('/api/settings/fetch-models', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    if (res.status === 401) {
      notifyIfUnauthorized(401, '/api/settings/fetch-models');
      return { ok: false, models: [], latencyMs: 0, error: '登录会话已过期，请重新登录' };
    }
    const data = await res
      .json()
      .catch(() => ({ ok: false, models: [], latencyMs: 0, error: `HTTP ${res.status}` }));
    return data as AiModelsListResult;
  },
  updateReaderSettings: (input: ReaderSettings) =>
    request<ReaderSettings>('/api/settings/reader', {
      method: 'PUT',
      body: JSON.stringify(input)
    }),
  updateVocabProfile: (input: VocabProfile) =>
    request<VocabProfile>('/api/settings/vocab-profile', {
      method: 'PUT',
      body: JSON.stringify(input)
    }),
  updatePassword: (input: PasswordUpdateInput) =>
    request<AppSettingsPublic>('/api/settings/security/password', {
      method: 'PUT',
      body: JSON.stringify(input)
    }),

  updateTtsSettings: (input: TtsSettingsUpdateInput) =>
    request<AppSettingsPublic>('/api/settings/tts', {
      method: 'PUT',
      body: JSON.stringify(input)
    }),
  testTtsConnection: async (input: TtsTestRequestInput): Promise<TtsTestResult> => {
    const res = await fetch('/api/tts/test', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input)
    });
    if (res.status === 401) {
      notifyIfUnauthorized(401, '/api/tts/test');
      return {
        ok: false,
        provider: input.provider ?? 'openai_compatible',
        latencyMs: 0,
        error: '登录会话已过期，请重新登录'
      };
    }
    const data = await res
      .json()
      .catch(() => ({ ok: false, provider: input.provider ?? 'openai_compatible', latencyMs: 0, error: `HTTP ${res.status}` }));
    return data as TtsTestResult;
  },
  synthesizeTtsBlob: async (
    input: TtsSpeakRequestInput,
    signal?: AbortSignal
  ): Promise<{ blob: Blob; contentType: string; cached: boolean; latencyMs: number }> => {
    const res = await fetch('/api/tts/speak', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal
    });
    if (!res.ok) {
      notifyIfUnauthorized(res.status, '/api/tts/speak');
      const err = await res.json().catch(() => ({}));
      throw new ApiError(
        (err as { error?: string }).error || `TTS 合成失败 (HTTP ${res.status})`,
        res.status
      );
    }
    const blob = await res.blob();
    return {
      blob,
      contentType: res.headers.get('content-type') || 'audio/mpeg',
      cached: res.headers.get('x-tts-cache') === 'HIT',
      latencyMs: Number(res.headers.get('x-tts-latency-ms') || 0)
    };
  },
  getTtsCacheStats: () => request<TtsCacheStats>('/api/tts/cache'),
  listFishVoices: (input: Partial<FishVoiceListRequestInput>) =>
    request<FishVoiceListResponse>('/api/tts/fish/voices', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  clearTtsCache: () =>
    request<{ clearedFiles: number }>('/api/tts/cache', {
      method: 'DELETE'
    }),
  getChapterTtsStatus: (bookId: string, chapterIndex: number) =>
    request<ChapterTtsStatusResponse>(
      `/api/tts/chapter-status?bookId=${encodeURIComponent(bookId)}&chapterIndex=${chapterIndex}`
    ),
  startChapterTtsPrefetch: (bookId: string, chapterIndex: number) =>
    request<{ job: TtsPrefetchJobSummary }>('/api/tts/prefetch-chapter', {
      method: 'POST',
      body: JSON.stringify({ bookId, chapterIndex })
    }),
  cancelTtsPrefetchJob: (jobId: string) =>
    request<{ job: TtsPrefetchJobSummary }>(`/api/tts/prefetch-jobs/${jobId}/cancel`, {
      method: 'POST'
    }),

  listBooks: () => request<{ books: BookSummary[] }>('/api/books'),
  getBookDetail: (bookId: string) => request<BookDetail>(`/api/books/${bookId}`),
  seedSampleBook: () =>
    request<ImportBookResult>('/api/books/seed-sample', { method: 'POST' }),
  importTextBook: (input: ImportTextInput) =>
    request<ImportBookResult>('/api/books/import-text', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  importFileBook: (params: {
    file: File;
    title?: string;
    author?: string;
    preprocessMode: PreprocessMode;
    preprocessScope: PreprocessScope;
    preprocessChapterCount: number;
  }) => {
    const form = new FormData();
    form.append('file', params.file);
    if (params.title?.trim()) form.append('title', params.title.trim());
    if (params.author?.trim()) form.append('author', params.author.trim());
    form.append('preprocessMode', params.preprocessMode);
    form.append('preprocessScope', params.preprocessScope);
    form.append('preprocessChapterCount', String(params.preprocessChapterCount));
    return request<ImportBookResult>('/api/books/import-file', {
      method: 'POST',
      body: form
    });
  },
  updateBook: (bookId: string, input: UpdateBookInput) =>
    request<BookDetail>(`/api/books/${bookId}`, {
      method: 'PATCH',
      body: JSON.stringify(input)
    }),
  deleteBook: (bookId: string) =>
    request<{ ok: boolean }>(`/api/books/${bookId}`, {
      method: 'DELETE'
    }),
  getChapterContent: (bookId: string, chapterIndex: number) =>
    request<ChapterContent>(`/api/books/${bookId}/chapters/${chapterIndex}`),
  saveReadingProgress: (bookId: string, chapterIndex: number, progressParagraph: number) =>
    request<{ ok: boolean }>(`/api/books/${bookId}/chapters/${chapterIndex}/progress`, {
      method: 'PUT',
      body: JSON.stringify({ progressParagraph })
    }),

  listPreprocessJobs: (bookId?: string) =>
    request<{ jobs: PreprocessJobSummary[] }>(
      bookId ? `/api/preprocess/jobs?bookId=${encodeURIComponent(bookId)}` : '/api/preprocess/jobs'
    ),
  startPreprocessJob: (input: StartPreprocessInput) =>
    request<{ job: PreprocessJobSummary }>('/api/preprocess/jobs', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  pausePreprocessJob: (jobId: string) =>
    request<{ job: PreprocessJobSummary }>(`/api/preprocess/jobs/${jobId}/pause`, {
      method: 'POST'
    }),
  resumePreprocessJob: (jobId: string) =>
    request<{ job: PreprocessJobSummary }>(`/api/preprocess/jobs/${jobId}/resume`, {
      method: 'POST'
    }),
  retryPreprocessJob: (jobId: string) =>
    request<{ job: PreprocessJobSummary }>(`/api/preprocess/jobs/${jobId}/retry`, {
      method: 'POST'
    }),
  cancelPreprocessJob: (jobId: string) =>
    request<{ job: PreprocessJobSummary }>(`/api/preprocess/jobs/${jobId}/cancel`, {
      method: 'POST'
    }),

  analyzeSentence: (sentenceId: string, input: Partial<AnalyzeSentenceInput> = {}) =>
    request<SentenceAnalysisResponse>(`/api/analysis/sentence/${sentenceId}`, {
      method: 'POST',
      body: JSON.stringify({ mode: input.mode ?? 'standard', force: input.force ?? false })
    }),
  lookupPhrase: (
    input: Omit<PhraseLookupInput, 'preferWordOnly' | 'forceAi'> & {
      preferWordOnly?: boolean;
      forceAi?: boolean;
    }
  ) =>
    request<PhraseLookupResponse>('/api/analysis/lookup', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  analyzeWordRoots: (input: WordRootLookupInput) =>
    request<WordRootsInfo>('/api/analysis/word-roots', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  saveUserChunks: (sentenceId: string, splitIndices: number[]) =>
    request<{ sentence: SentenceRecord }>(`/api/analysis/sentence/${sentenceId}/user-chunks`, {
      method: 'PUT',
      body: JSON.stringify({ splitIndices })
    }),
  switchChunkSource: (sentenceId: string, source: 'ai' | 'user', resetUser = false) =>
    request<{ sentence: SentenceRecord }>(`/api/analysis/sentence/${sentenceId}/chunk-source`, {
      method: 'PUT',
      body: JSON.stringify({ source, resetUser })
    }),
  critiqueUserChunks: (sentenceId: string, splitIndices?: number[]) =>
    request<ChunkCritiqueResponse>(`/api/analysis/sentence/${sentenceId}/critique-chunks`, {
      method: 'POST',
      body: JSON.stringify(splitIndices !== undefined ? { splitIndices } : {})
    }),
  getChapterWebPrompt: (
    input: Omit<ChapterWebPromptInput, 'packetSize'> & { packetSize?: number }
  ) =>
    request<ChapterWebPromptResponse>('/api/analysis/web-prompt', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  importChapterWebResponse: (input: ChapterWebImportInput) =>
    request<ChapterWebImportResponse>('/api/analysis/web-import', {
      method: 'POST',
      body: JSON.stringify(input)
    }),

  listVocab: (params?: {
    q?: string;
    kind?: VocabItemKind | '';
    bookId?: string;
    dueOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    if (params?.kind) qs.set('kind', params.kind);
    if (params?.bookId) qs.set('bookId', params.bookId);
    if (params?.dueOnly) qs.set('dueOnly', 'true');
    const queryStr = qs.toString();
    return request<VocabListResponse>(`/api/vocab${queryStr ? `?${queryStr}` : ''}`);
  },
  createVocabItem: (input: CreateVocabItemInput) =>
    request<{ item: VocabItemRecord; alreadyExisted: boolean }>('/api/vocab', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  updateVocabItem: (id: string, input: UpdateVocabItemInput) =>
    request<{ item: VocabItemRecord }>(`/api/vocab/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(input)
    }),
  reviewVocabItem: (id: string, quality: 1 | 2 | 3 | 4) =>
    request<{ item: VocabItemRecord; stats: VocabStats }>(`/api/vocab/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ quality })
    }),
  deleteVocabItem: (id: string) =>
    request<{ ok: boolean; stats: VocabStats }>(`/api/vocab/${id}`, {
      method: 'DELETE'
    }),

  getTrainingOverview: () => request<DailyTrainingOverview>('/api/training/overview'),
  getPreReadingWorkout: (bookId: string, chapterIndex: number, duration = 3) =>
    request<{ plan: WorkoutPlan }>(
      `/api/training/pre-reading/${bookId}/${chapterIndex}?duration=${duration}`
    ),
  skipPreReadingWorkout: (bookId: string, chapterIndex: number) =>
    request<{ ok: boolean }>(`/api/training/pre-reading/${bookId}/${chapterIndex}/skip`, {
      method: 'POST'
    }),
  createDailyWorkoutPlan: (params: { useAiPassage?: boolean; durationMinutes?: 3 | 5 } = {}) =>
    request<{ plan: WorkoutPlan }>('/api/training/daily/plan', {
      method: 'POST',
      body: JSON.stringify(params)
    }),
  evaluateSlashPractice: (input: EvaluateSlashPracticeInput) =>
    request<{
      evaluation: {
        score: number;
        summary: string;
        brokenPhrases: Array<{ phrase: string; meaning?: string; reason: string }>;
        tips: string[];
        diffs: Array<{
          splitAfter: number;
          status: 'exact' | 'user_only' | 'ai_only' | 'breaks_phrase';
          brokenPhrase?: string;
        }>;
        comparison: { exactMatches: number; userSplits: number; aiSplits: number };
      };
    }>('/api/training/evaluate-slash', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  completeTrainingSession: (input: CompleteTrainingSessionInput) =>
    request<{ session: TrainingSessionRecord; overview: DailyTrainingOverview }>(
      '/api/training/complete',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    ),

  getAssessmentWords: () =>
    request<{ items: VocabAssessmentItem[] }>('/api/studio/assessment/words'),
  submitVocabAssessment: (input: VocabAssessmentSubmitInput) =>
    request<{ result: VocabAssessmentResult; vocabProfile: VocabProfile }>(
      '/api/studio/assessment/score',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    ),
  listStudioCreations: () => request<{ creations: BookDetail[] }>('/api/studio/creations'),
  generateStudioArticle: (input: GenerateArticleInput) =>
    request<{
      book: BookDetail;
      usedReviewPhrases: string[];
      ttsPrefetchStarted?: boolean;
      annotationQueued?: boolean;
    }>(
      '/api/studio/articles',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    ),
  createStudioNovelOutline: (input: CreateNovelInput) =>
    request<{ book: BookDetail; usedReviewPhrases: string[] }>('/api/studio/novels/outline', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  createStudioNovel: (input: CreateNovelInput) =>
    request<{
      book: BookDetail;
      usedReviewPhrases: string[];
      ttsPrefetchStarted?: boolean;
      annotationQueued?: boolean;
    }>(
      '/api/studio/novels',
      {
        method: 'POST',
        body: JSON.stringify(input)
      }
    ),
  continueStudioNovel: (bookId: string, input: ContinueNovelInput) =>
    request<{
      book: BookDetail;
      newChapterIndex: number;
      usedReviewPhrases: string[];
      ttsPrefetchStarted?: boolean;
      annotationQueued?: boolean;
    }>(`/api/studio/novels/${bookId}/next-chapter`, {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  getStudioWebPrompt: (input: StudioWebTaskInput) =>
    request<StudioWebPromptResponse>('/api/studio/web-prompt', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  importStudioWebResponse: (input: StudioWebImportInput) =>
    request<StudioWebImportResponse>('/api/studio/web-import', {
      method: 'POST',
      body: JSON.stringify(input)
    }),

  getBackupStatus: () => request<BackupStatusResponse>('/api/backups/status'),
  updateBackupConfig: (input: BackupConfigUpdateInput) =>
    request<{ config: BackupSettingsPublic; status: BackupStatusResponse }>('/api/backups/config', {
      method: 'PUT',
      body: JSON.stringify(input)
    }),
  testRemoteBackup: async (input?: BackupConfigUpdateInput): Promise<RemoteTestResult> => {
    const res = await fetch('/api/backups/test-remote', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input ?? {})
    });
    if (res.status === 401) {
      notifyIfUnauthorized(401, '/api/backups/test-remote');
      return { ok: false, provider: input?.provider === 's3' ? 's3' : 'webdav', message: '登录会话已过期，请重新登录' };
    }
    const raw = (await res.json().catch(() => ({}))) as Partial<RemoteTestResult> & {
      error?: string;
    };
    return {
      ok: Boolean(raw.ok),
      provider: raw.provider === 's3' ? 's3' : input?.provider === 's3' ? 's3' : 'webdav',
      message: raw.message || raw.error || `HTTP ${res.status}`,
      remoteFilesCount: raw.remoteFilesCount
    };
  },
  exportLocalBackup: async (encryptionPassword?: string): Promise<{ filename: string; blob: Blob }> => {
    const res = await fetch('/api/backups/local/export', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ encryptionPassword: encryptionPassword?.trim() || undefined })
    });
    if (!res.ok) {
      notifyIfUnauthorized(res.status, '/api/backups/local/export');
      const err = await res.json().catch(() => ({}));
      throw new ApiError((err as { error?: string }).error || '导出备份失败', res.status);
    }
    const filename = res.headers.get('x-backup-filename') || 'readbook-backup.zip';
    const blob = await res.blob();
    return { filename, blob };
  },
  restoreLocalBackup: (file: File, encryptionPassword?: string) => {
    const form = new FormData();
    form.append('file', file);
    if (encryptionPassword?.trim()) {
      form.append('encryptionPassword', encryptionPassword.trim());
    }
    return request<BackupRestoreResult>('/api/backups/local/restore', {
      method: 'POST',
      body: form
    });
  },
  runRemoteBackupNow: () =>
    request<{ record: BackupRecordItem; prunedCount: number; status: BackupStatusResponse }>(
      '/api/backups/remote/now',
      { method: 'POST' }
    ),
  listRemoteBackups: () => request<{ files: RemoteBackupFile[] }>('/api/backups/remote/list'),
  restoreRemoteBackup: (input: RemoteRestoreInput) =>
    request<BackupRestoreResult>('/api/backups/remote/restore', {
      method: 'POST',
      body: JSON.stringify(input)
    }),
  deleteRemoteBackup: (filename: string) =>
    request<{ ok: boolean }>(`/api/backups/remote/${encodeURIComponent(filename)}`, {
      method: 'DELETE'
    })
};
