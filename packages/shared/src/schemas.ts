import { z } from 'zod';

export const aiReasoningEffortSchema = z.enum([
  'auto',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh'
]);

const httpUrlSchema = (message: string) =>
  z
    .string()
    .trim()
    .max(1000)
    .url(message)
    .refine((value) => /^https?:\/\//i.test(value), {
      message: 'URL 必须以 http:// 或 https:// 开头'
    });

export const aiSettingsUpdateSchema = z.object({
  baseUrl: httpUrlSchema('请输入有效的 API Base URL (如 https://api.openai.com/v1)'),
  apiKey: z.string().max(1000).optional(),
  clearApiKey: z.boolean().optional(),
  fastModel: z.string().trim().min(1, '请填写快速/经济模型名称').max(200),
  strongModel: z.string().trim().min(1, '请填写深度/创作模型名称').max(200),
  fastReasoningEffort: aiReasoningEffortSchema.optional(),
  strongReasoningEffort: aiReasoningEffortSchema.optional(),
  timeoutMs: z.number().int().min(5000).max(300000).default(90000),
  concurrency: z.number().int().min(1).max(8).default(3)
});

export const aiTestRequestSchema = z.object({
  baseUrl: httpUrlSchema('请输入有效的 API Base URL').optional(),
  apiKey: z.string().max(1000).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  reasoningEffort: aiReasoningEffortSchema.optional(),
  target: z.enum(['fast', 'strong']).default('fast')
});

export const aiModelsFetchRequestSchema = z.object({
  baseUrl: httpUrlSchema('请输入有效的 API Base URL').optional(),
  apiKey: z.string().max(1000).optional()
});

export const ttsProviderSchema = z.enum(['browser', 'fish_audio', 'openai_compatible', 'custom_http']);
export const ttsAccentSchema = z.enum(['en-US', 'en-GB', 'en-AU', 'en-CA', 'en-IN']);
export const ttsResponseFormatSchema = z.enum(['mp3', 'opus', 'wav', 'aac']);
export const ttsCustomMethodSchema = z.enum(['POST', 'GET']);
export const ttsFishLatencySchema = z.enum(['normal', 'balanced']);

export const ttsSettingsUpdateSchema = z
  .object({
    provider: ttsProviderSchema.default('browser'),
    accent: ttsAccentSchema.default('en-US'),
    speed: z.number().min(0.5).max(2.0).default(0.95),
    browserVoiceName: z.string().max(200).default(''),
    browserPitch: z.number().min(0.7).max(1.3).default(1.0),
    fishApiKey: z.string().optional(),
    clearFishApiKey: z.boolean().optional(),
    fishModel: z.string().trim().max(100).default('s2.1-pro'),
    fishVoiceId: z.string().trim().max(200).default(''),
    fishVoiceLabel: z.string().trim().max(200).default(''),
    fishLatency: ttsFishLatencySchema.default('balanced'),
    baseUrl: z.string().trim().max(1000).default(''),
    apiKey: z.string().optional(),
    clearApiKey: z.boolean().optional(),
    reuseAiCredentials: z.boolean().default(false),
    model: z.string().trim().max(200).default('tts-1'),
    voice: z.string().trim().max(200).default('nova'),
    responseFormat: ttsResponseFormatSchema.default('mp3'),
    instructions: z.string().trim().max(600).default(''),
    customMethod: ttsCustomMethodSchema.default('POST'),
    customApiKeyHeader: z.string().trim().max(100).default('Authorization'),
    customHeaders: z.string().max(2000).default(''),
    customBodyTemplate: z.string().max(4000).default(''),
    fallbackToBrowser: z.boolean().default(true),
    autoPrefetchChapter: z.boolean().default(false),
    autoPrefetchAfterAiWrite: z.boolean().default(false)
  })
  .superRefine((data, ctx) => {
    if (data.provider === 'openai_compatible' && !data.reuseAiCredentials) {
      if (!data.baseUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['baseUrl'],
          message: '请填写 OpenAI 兼容 TTS 接口地址，或勾选复用 AI 接口配置'
        });
      }
    }
    if (data.provider === 'custom_http' && !data.baseUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseUrl'],
        message: '请填写自定义 HTTP TTS 接口 URL'
      });
    }
    if (data.baseUrl && !/^https?:\/\//i.test(data.baseUrl)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseUrl'],
        message: 'TTS 接口地址必须以 http:// 或 https:// 开头'
      });
    }
    if (data.customHeaders.trim().length > 0) {
      try {
        const parsed = JSON.parse(data.customHeaders);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['customHeaders'],
            message: '自定义请求头必须是 JSON 对象，例如 {"X-Foo": "bar"}'
          });
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['customHeaders'],
          message: '自定义请求头 JSON 格式有误'
        });
      }
    }
  });

export const ttsSpeakRequestSchema = z.object({
  text: z.string().trim().min(1, '朗读文本不能为空').max(2500, '单次朗读文本请控制在 2500 字符以内'),
  voice: z.string().trim().max(200).optional(),
  accent: ttsAccentSchema.optional(),
  speed: z.number().min(0.5).max(2.0).optional()
});

export const ttsPrefetchChapterSchema = z.object({
  bookId: z.string().min(1, '缺少书籍 ID'),
  chapterIndex: z.number().int().min(0)
});

export const ttsTestRequestSchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .default('The meeting group decided to move forward with the new proposal.'),
    provider: ttsProviderSchema.optional(),
    accent: ttsAccentSchema.optional(),
    speed: z.number().min(0.5).max(2.0).optional(),
    fishApiKey: z.string().max(1000).optional(),
    fishModel: z.string().trim().max(100).optional(),
    fishVoiceId: z.string().trim().max(200).optional(),
    fishLatency: ttsFishLatencySchema.optional(),
    baseUrl: z.string().trim().max(1000).optional(),
    apiKey: z.string().max(1000).optional(),
    reuseAiCredentials: z.boolean().optional(),
    model: z.string().trim().max(200).optional(),
    voice: z.string().trim().max(200).optional(),
    responseFormat: ttsResponseFormatSchema.optional(),
    instructions: z.string().trim().max(600).optional(),
    customMethod: ttsCustomMethodSchema.optional(),
    customApiKeyHeader: z.string().trim().max(100).optional(),
    customHeaders: z.string().max(2000).optional(),
    customBodyTemplate: z.string().max(4000).optional()
  })
  .superRefine((data, ctx) => {
    if (data.baseUrl && !/^https?:\/\//i.test(data.baseUrl)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseUrl'],
        message: 'TTS 接口地址必须以 http:// 或 https:// 开头'
      });
    }
    if (data.customHeaders && data.customHeaders.trim().length > 0) {
      try {
        const parsed = JSON.parse(data.customHeaders);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['customHeaders'],
            message: '自定义请求头必须是 JSON 对象，例如 {"X-Foo": "bar"}'
          });
        }
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['customHeaders'],
          message: '自定义请求头 JSON 格式有误'
        });
      }
    }
  });

export const fishVoiceListRequestSchema = z.object({
  apiKey: z.string().optional(),
  query: z.string().trim().max(100).optional().default(''),
  self: z.boolean().optional().default(false),
  page: z.number().int().min(1).max(200).optional().default(1),
  pageSize: z.number().int().min(4).max(40).optional().default(12),
  language: z.string().trim().max(10).optional().default('en')
});

export const readerSettingsSchema = z.object({
  theme: z.enum(['light', 'sepia', 'dark']),
  fontFamily: z.enum(['serif', 'sans', 'mono']),
  fontSize: z.number().int().min(14).max(30),
  lineHeight: z.number().min(1.4).max(2.4),
  maxWidth: z.number().int().min(560).max(1080),
  chunkDelimiterStyle: z.enum(['slash', 'pipe', 'gap', 'card']),
  showChunkDelimiters: z.boolean(),
  showChunkGloss: z.boolean(),
  promptPreReadingWorkout: z.boolean(),
  speechRate: z.number().min(0.6).max(1.6)
});

export const vocabProfileSchema = z.object({
  cefrLevel: z.enum(['A2', 'B1', 'B2', 'C1', 'C2']),
  vocabSize: z.number().int().min(500).max(30000),
  targetUnknownRatio: z.number().min(1).max(15),
  includeReviewPhrases: z.boolean()
});

export const passwordUpdateSchema = z.object({
  currentPassword: z.string().optional(),
  newPassword: z.string().min(4, '密码长度至少为 4 位').max(128).nullable()
});

export const loginRequestSchema = z.object({
  password: z.string().min(1, '请输入访问密码')
});

export const preprocessModeSchema = z.enum(['none', 'light', 'standard', 'deep']);
export const activePreprocessModeSchema = z.enum(['light', 'standard', 'deep']);
export const preprocessScopeSchema = z.enum(['all', 'first_n', 'chapters']);

export const importTextSchema = z.object({
  title: z.string().trim().min(1, '请输入书名或文章标题').max(200),
  author: z.string().trim().max(120).optional().default(''),
  description: z.string().trim().max(1000).optional().default(''),
  content: z
    .string()
    .trim()
    .min(10, '正文内容太短，请至少输入 10 个字符')
    .max(5_000_000, '正文内容过大，请控制在 500 万字符以内'),
  sourceType: z.enum(['paste', 'txt', 'md']).default('paste'),
  preprocessMode: preprocessModeSchema.default('none'),
  preprocessScope: preprocessScopeSchema.default('all'),
  preprocessChapterCount: z.number().int().min(1).max(100).optional().default(3)
});

export const startPreprocessSchema = z.object({
  bookId: z.string().min(1).max(128),
  mode: activePreprocessModeSchema.default('light'),
  scope: preprocessScopeSchema.default('all'),
  firstN: z.number().int().min(1).max(100).optional().default(3),
  chapterIndices: z.array(z.number().int().min(0)).max(2000).optional()
});

export const analyzeSentenceSchema = z.object({
  mode: activePreprocessModeSchema.default('standard'),
  force: z.boolean().optional().default(false)
});

export const phraseLookupSchema = z.object({
  sentenceId: z.string().min(1),
  tokenIndex: z.number().int().min(0),
  spanStart: z.number().int().min(0).optional(),
  spanEnd: z.number().int().min(0).optional(),
  preferWordOnly: z.boolean().optional().default(false),
  forceAi: z.boolean().optional().default(false)
});

export const wordRootLookupSchema = z.object({
  word: z.string().trim().min(1, '请提供要拆解的英文单词').max(64),
  sentenceContext: z.string().trim().max(1500).optional()
});

export const saveUserChunksSchema = z.object({
  splitIndices: z.array(z.number().int().min(0)).max(500)
});

export const switchChunkSourceSchema = z.object({
  source: z.enum(['ai', 'user']),
  resetUser: z.boolean().optional().default(false)
});

export const critiqueChunksSchema = z.object({
  splitIndices: z.array(z.number().int().min(0)).max(500).optional()
});

export const createVocabItemSchema = z.object({
  text: z.string().trim().min(1, '词组或意群文本不能为空').max(300),
  lemma: z.string().trim().max(200).optional().default(''),
  kind: z.enum(['phrase', 'chunk', 'word']).default('phrase'),
  meaning: z.string().trim().min(1, '释义不能为空').max(1000),
  phonetic: z.string().trim().max(120).optional().default(''),
  note: z.string().trim().max(1000).optional().default(''),
  contextSentence: z.string().trim().max(1500).optional().default(''),
  bookId: z.string().nullable().optional().default(null),
  chapterId: z.string().nullable().optional().default(null)
});

export const updateVocabItemSchema = z.object({
  meaning: z.string().trim().min(1).max(1000).optional(),
  note: z.string().trim().max(1000).optional(),
  kind: z.enum(['phrase', 'chunk', 'word']).optional(),
  masteryLevel: z.number().int().min(0).max(5).optional()
});

export const REVIEW_QUALITY = {
  AGAIN: 1,
  HARD: 2,
  GOOD: 3,
  EASY: 4
} as const;

export const reviewVocabItemSchema = z.object({
  quality: z.union([
    z.literal(REVIEW_QUALITY.AGAIN),
    z.literal(REVIEW_QUALITY.HARD),
    z.literal(REVIEW_QUALITY.GOOD),
    z.literal(REVIEW_QUALITY.EASY)
  ])
});

export const completeTrainingSessionSchema = z.object({
  type: z.enum(['pre_reading', 'daily']),
  bookId: z.string().nullable().optional().default(null),
  chapterId: z.string().nullable().optional().default(null),
  durationSec: z.number().int().min(1).max(7200),
  wpmScore: z.number().int().min(0).max(1000).default(0),
  chunkAccuracy: z.number().min(0).max(100).default(0),
  phrasesReviewed: z.number().int().min(0).max(500).default(0),
  details: z.record(z.unknown()).optional()
});

export const evaluateSlashPracticeSchema = z.object({
  tokens: z.array(z.string().max(128)).min(2).max(500),
  userSplits: z.array(z.number().int().min(0)).max(500),
  aiChunks: z
    .array(
      z.object({
        start: z.number().int().min(0),
        end: z.number().int().min(0),
        role: z.string().max(120).optional(),
        gloss: z.string().max(500).optional()
      })
    )
    .max(500),
  phrases: z
    .array(
      z.object({
        start: z.number().int().min(0),
        end: z.number().int().min(0),
        text: z.string().max(300),
        lemma: z.string().max(300),
        type: z.string().max(120),
        meaning: z.string().max(1000),
        note: z.string().max(1000).optional()
      })
    )
    .max(500)
    .optional()
    .default([])
});

export const vocabAssessmentSubmitSchema = z.object({
  answers: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        known: z.enum(['known', 'fuzzy', 'unknown'])
      })
    )
    .max(500),
  applyToProfile: z.boolean().optional().default(true)
});

export const generateArticleSchema = z.object({
  topic: z.string().trim().min(2, '请输入文章主题或关键词').max(300),
  style: z.enum(['story', 'editorial', 'dialogue', 'science']).default('story'),
  wordCount: z.number().int().min(150).max(2000).default(450),
  cefrLevel: z.enum(['A2', 'B1', 'B2', 'C1', 'C2']).optional(),
  vocabSize: z.number().int().min(500).max(30000).optional(),
  targetUnknownRatio: z.number().min(1).max(15).optional(),
  includeReviewPhrases: z.boolean().optional(),
  annotateChunks: z.boolean().optional().default(true),
  autoPrefetchTts: z.boolean().optional()
});

export const createNovelSchema = z.object({
  genre: z
    .enum(['mystery', 'scifi', 'workplace', 'fantasy', 'historical', 'slice_of_life'])
    .default('mystery'),
  premise: z.string().trim().max(600).optional().default(''),
  title: z.string().trim().max(160).optional().default(''),
  targetChapters: z.number().int().min(2).max(30).default(6),
  wordsPerChapter: z.number().int().min(200).max(1600).default(500),
  cefrLevel: z.enum(['A2', 'B1', 'B2', 'C1', 'C2']).optional(),
  vocabSize: z.number().int().min(500).max(30000).optional(),
  targetUnknownRatio: z.number().min(1).max(15).optional(),
  includeReviewPhrases: z.boolean().optional(),
  annotateChunks: z.boolean().optional().default(true),
  autoPrefetchTts: z.boolean().optional()
});

export const continueNovelSchema = z.object({
  directionHint: z.string().trim().max(500).optional().default(''),
  wordsPerChapter: z.number().int().min(200).max(1600).optional(),
  includeReviewPhrases: z.boolean().optional(),
  annotateChunks: z.boolean().optional().default(true),
  autoPrefetchTts: z.boolean().optional()
});

export const backupConfigUpdateSchema = z
  .object({
    provider: z.enum(['none', 'webdav', 's3']),
    scheduleEnabled: z.boolean().default(false),
    cronExpression: z.string().trim().min(5).max(60).default('0 3 * * *'),
    retentionCount: z.number().int().min(1).max(100).default(7),
    encryptBackups: z.boolean().default(false),
    encryptionPassword: z.string().max(1000).optional(),
    clearEncryptionPassword: z.boolean().optional(),
    webdav: z.object({
      url: z.string().trim().max(1000).default(''),
      username: z.string().trim().max(300).default(''),
      password: z.string().max(1000).optional(),
      clearPassword: z.boolean().optional(),
      remotePath: z.string().trim().max(500).default('/ReadBookBackups')
    }),
    s3: z.object({
      endpoint: z.string().trim().max(1000).default(''),
      region: z.string().trim().max(120).default('auto'),
      bucket: z.string().trim().max(255).default(''),
      prefix: z.string().trim().max(500).default('readbook-backups/'),
      accessKeyId: z.string().trim().max(300).default(''),
      secretAccessKey: z.string().max(1000).optional(),
      clearSecretAccessKey: z.boolean().optional(),
      forcePathStyle: z.boolean().default(true)
    })
  })
  .superRefine((data, ctx) => {
    if (data.webdav.url && !/^https?:\/\//i.test(data.webdav.url)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['webdav', 'url'],
        message: 'WebDAV URL 必须以 http:// 或 https:// 开头'
      });
    }
    if (data.s3.endpoint && !/^https?:\/\//i.test(data.s3.endpoint)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['s3', 'endpoint'],
        message: 'S3 Endpoint 必须以 http:// 或 https:// 开头'
      });
    }
  });

export const remoteRestoreSchema = z.object({
  filename: z.string().trim().min(1, '请选择要恢复的远程备份文件'),
  encryptionPassword: z.string().optional()
});

export const updateBookSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(200).optional(),
  author: z.string().trim().max(120).optional(),
  description: z.string().trim().max(1000).optional()
});

export const updateProgressSchema = z.object({
  progressParagraph: z.number().int().min(0)
});

export const chapterWebPromptSchema = z.object({
  bookId: z.string().min(1, '缺少书籍 ID'),
  chapterIndex: z.number().int().min(0),
  mode: activePreprocessModeSchema.default('standard'),
  onlyPending: z.boolean().optional().default(true),
  packetSize: z.number().int().min(10).max(80).optional().default(45)
});

export const chapterWebImportSchema = z.object({
  bookId: z.string().min(1, '缺少书籍 ID').max(128),
  chapterIndex: z.number().int().min(0),
  mode: activePreprocessModeSchema.default('standard'),
  sentenceIds: z.array(z.string().min(1).max(128)).max(500).optional(),
  force: z.boolean().optional().default(false),
  rawResponse: z.string().trim().min(2, '请粘贴网页 AI 返回的 JSON 结果').max(500000)
});

export const studioWebTaskSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('article'),
    params: generateArticleSchema
  }),
  z.object({
    kind: z.literal('novel_outline'),
    params: createNovelSchema
  }),
  z.object({
    kind: z.literal('novel_create'),
    params: createNovelSchema
  }),
  z.object({
    kind: z.literal('novel_continue'),
    bookId: z.string().min(1, '缺少小说书籍 ID'),
    params: continueNovelSchema
  })
]);

export const studioWebImportSchema = z.object({
  task: studioWebTaskSchema,
  rawResponse: z.string().trim().min(2, '请粘贴网页 AI 返回的 JSON 结果').max(500000)
});

export type AiSettingsUpdateInput = z.infer<typeof aiSettingsUpdateSchema>;
export type AiTestRequestInput = z.infer<typeof aiTestRequestSchema>;
export type AiModelsFetchRequestInput = z.infer<typeof aiModelsFetchRequestSchema>;
export type TtsSettingsUpdateInput = z.infer<typeof ttsSettingsUpdateSchema>;
export type TtsSpeakRequestInput = z.infer<typeof ttsSpeakRequestSchema>;
export type TtsPrefetchChapterInput = z.infer<typeof ttsPrefetchChapterSchema>;
export type TtsTestRequestInput = z.infer<typeof ttsTestRequestSchema>;
export type FishVoiceListRequestInput = z.infer<typeof fishVoiceListRequestSchema>;
export type ReaderSettingsInput = z.infer<typeof readerSettingsSchema>;
export type VocabProfileInput = z.infer<typeof vocabProfileSchema>;
export type PasswordUpdateInput = z.infer<typeof passwordUpdateSchema>;
export type LoginRequestInput = z.infer<typeof loginRequestSchema>;
export type ImportTextInput = z.infer<typeof importTextSchema>;
export type StartPreprocessInput = z.infer<typeof startPreprocessSchema>;
export type AnalyzeSentenceInput = z.infer<typeof analyzeSentenceSchema>;
export type PhraseLookupInput = z.infer<typeof phraseLookupSchema>;
export type WordRootLookupInput = z.infer<typeof wordRootLookupSchema>;
export type SaveUserChunksInput = z.infer<typeof saveUserChunksSchema>;
export type SwitchChunkSourceInput = z.infer<typeof switchChunkSourceSchema>;
export type CritiqueChunksInput = z.infer<typeof critiqueChunksSchema>;
export type CreateVocabItemInput = z.infer<typeof createVocabItemSchema>;
export type UpdateVocabItemInput = z.infer<typeof updateVocabItemSchema>;
export type ReviewVocabItemInput = z.infer<typeof reviewVocabItemSchema>;
export type CompleteTrainingSessionInput = z.infer<typeof completeTrainingSessionSchema>;
export type EvaluateSlashPracticeInput = z.infer<typeof evaluateSlashPracticeSchema>;
export type VocabAssessmentSubmitInput = z.infer<typeof vocabAssessmentSubmitSchema>;
export type GenerateArticleInput = z.infer<typeof generateArticleSchema>;
export type CreateNovelInput = z.infer<typeof createNovelSchema>;
export type ContinueNovelInput = z.infer<typeof continueNovelSchema>;
export type BackupConfigUpdateInput = z.infer<typeof backupConfigUpdateSchema>;
export type RemoteRestoreInput = z.infer<typeof remoteRestoreSchema>;
export type UpdateBookInput = z.infer<typeof updateBookSchema>;
export type UpdateProgressInput = z.infer<typeof updateProgressSchema>;
export type ChapterWebPromptInput = z.infer<typeof chapterWebPromptSchema>;
export type ChapterWebImportInput = z.infer<typeof chapterWebImportSchema>;
export type StudioWebTaskInput = z.infer<typeof studioWebTaskSchema>;
export type StudioWebImportInput = z.infer<typeof studioWebImportSchema>;
