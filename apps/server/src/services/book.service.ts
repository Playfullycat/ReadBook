import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnalysisStatus,
  BookDetail,
  BookSourceType,
  BookSummary,
  ChapterContent,
  ChapterParagraph,
  ChapterSummary,
  ImportTextInput,
  PreprocessMode,
  SentenceChunk,
  SentenceGrammar,
  SentencePhrase,
  SentenceRecord,
  StoryBible,
  UpdateBookInput
} from '@readbook/shared';
import type { DatabaseContext } from '../db/index.js';
import { loadCumulativeChapterGlossary } from '../db/chapter-glossary.js';
import type { ServerConfig } from '../config.js';
import { isPathInsideDir, resolveContainedPath } from '../lib/url-guard.js';
import {
  buildChapterSentences,
  parsePlainTextToChapters,
  type ParsedChapter
} from '../lib/text-parser.js';
import { parseEpub } from '../lib/epub-parser.js';

interface BookRow {
  id: string;
  title: string;
  author: string;
  description: string;
  source_type: BookSourceType;
  cover_path: string | null;
  raw_file_path: string | null;
  level_tag: string | null;
  story_bible_json: string | null;
  preprocess_status: AnalysisStatus;
  preprocess_mode: PreprocessMode;
  total_chapters: number;
  word_count: number;
  last_chapter_index: number;
  last_read_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ChapterRow {
  id: string;
  book_id: string;
  chapter_index: number;
  title: string;
  word_count: number;
  analysis_status: AnalysisStatus;
  analysis_level: PreprocessMode;
  progress_paragraph: number;
  pre_reading_done: number;
  paragraph_count: number;
  sentence_count: number;
}

interface SentenceRow {
  id: string;
  chapter_id: string;
  paragraph_index: number;
  sentence_index: number;
  text: string;
  tokens_json: string;
  ai_chunks_json: string | null;
  user_chunks_json: string | null;
  active_chunk_source: 'ai' | 'user';
  phrases_json: string | null;
  translation: string | null;
  grammar_json: string | null;
  analyzed_level: PreprocessMode;
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function mapBookRow(row: BookRow): BookSummary {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    description: row.description,
    sourceType: row.source_type,
    coverUrl: row.cover_path ? `/api/books/${row.id}/cover` : null,
    levelTag: row.level_tag,
    preprocessStatus: row.preprocess_status,
    preprocessMode: row.preprocess_mode,
    totalChapters: Number(row.total_chapters),
    wordCount: Number(row.word_count),
    lastChapterIndex: Number(row.last_chapter_index),
    lastReadAt: row.last_read_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapChapterRow(row: ChapterRow): ChapterSummary {
  return {
    id: row.id,
    bookId: row.book_id,
    chapterIndex: Number(row.chapter_index),
    title: row.title,
    wordCount: Number(row.word_count),
    analysisStatus: row.analysis_status,
    analysisLevel: row.analysis_level,
    progressParagraph: Number(row.progress_paragraph),
    preReadingDone: Number(row.pre_reading_done) === 1,
    paragraphCount: Number(row.paragraph_count),
    sentenceCount: Number(row.sentence_count)
  };
}

const SAMPLE_BOOK_CONTENT = `# Chapter 1: Breaking Free from Word-by-Word Reading

Every Monday morning, the meeting group gathered around the oak table to move forward with their weekly reading experiment. Most of them had studied English for more than ten years, yet they still felt exhausted after reading only three pages of an original novel.

Dr. Clara Lin, who led the study, pointed out a surprisingly simple reason. Whenever an unfamiliar phrase appeared, readers tended to stop dead in their tracks and look up every single word one by one. By the time they checked the third word, they had already lost track of the main idea of the sentence.

"In light of how human working memory works," Clara explained, "our brains can only hold a handful of isolated units at once. When you read word by word, you burn through your memory capacity before the sentence even ends."

Instead of decoding isolated words, fluent readers take advantage of natural semantic chunks. They absorb "the meeting group" as a single image, "decided to move forward" as a single action, and "before the end of the quarter" as a single time frame. Once you start seeing phrases as unified blocks, reading speed rises effortlessly without sacrificing comprehension.

# Chapter 2: Building Your Chunk Reflex

During the second week, the meeting group tried a three-minute warm-up before opening each new chapter. First, they glanced through five recurring expressions from the upcoming text, such as "come up with", "make sense of", and "in the long run".

Next, they practiced marking chunk boundaries on their own. At first, several learners accidentally placed a slash right in the middle of tight collocations—splitting "meeting / group" or "look / forward to". Seeing that visual mismatch immediately trained their eyes to recognize words that belong together.

At the end of the day, reading English fluently is less about memorizing endless word lists and more about noticing recurring rhythm and meaning groups. Little by little, your eyes widen their span, and English begins to flow straight into thought.`;

export class BookService {
  constructor(
    private readonly dbCtx: DatabaseContext,
    private readonly config: ServerConfig
  ) {}

  private persistBookFiles(
    bookId: string,
    rawFile?: { ext: string; data: Buffer },
    cover?: { ext: string; data: Buffer }
  ): { rawFilePath: string | null; coverPath: string | null } {
    if (this.config.dbPath === ':memory:') {
      return { rawFilePath: null, coverPath: null };
    }

    const dir = path.join(this.config.booksDir, bookId);
    try {
      fs.mkdirSync(dir, { recursive: true });

      let rawFilePath: string | null = null;
      let coverPath: string | null = null;

      if (rawFile) {
        const safeExt = rawFile.ext.replace(/[^a-zA-Z0-9.]/g, '') || '.bin';
        const target = path.join(dir, `source${safeExt}`);
        fs.writeFileSync(target, rawFile.data);
        rawFilePath = path.relative(this.config.dataDir, target);
      }

      if (cover) {
        const safeExt = cover.ext.replace(/[^a-zA-Z0-9.]/g, '') || '.jpg';
        const target = path.join(dir, `cover${safeExt}`);
        fs.writeFileSync(target, cover.data);
        coverPath = path.relative(this.config.dataDir, target);
      }

      return { rawFilePath, coverPath };
    } catch (err) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
      throw err;
    }
  }

  private saveParsedBook(params: {
    title: string;
    author: string;
    description: string;
    sourceType: BookSourceType;
    preprocessMode: PreprocessMode;
    levelTag?: string | null;
    chapters: ParsedChapter[];
    rawFile?: { ext: string; data: Buffer };
    cover?: { ext: string; data: Buffer };
  }): BookDetail {
    if (params.chapters.length === 0) {
      throw new Error('未能解析出有效正文内容，请检查文件或文本内容');
    }

    const bookId = crypto.randomUUID();
    const totalWordCount = params.chapters.reduce((sum, ch) => sum + ch.wordCount, 0);
    const { rawFilePath, coverPath } = this.persistBookFiles(bookId, params.rawFile, params.cover);

    const db = this.dbCtx.db;
    let txStarted = false;
    try {
      const insertBook = db.prepare(`
        INSERT INTO books (
          id, title, author, description, source_type,
          cover_path, raw_file_path, level_tag,
          preprocess_status, preprocess_mode,
          total_chapters, word_count, last_chapter_index
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'none', ?, ?, ?, 0)
      `);

      const insertChapter = db.prepare(`
        INSERT INTO chapters (
          id, book_id, chapter_index, title, raw_text, word_count,
          analysis_status, analysis_level, progress_paragraph, pre_reading_done
        ) VALUES (?, ?, ?, ?, ?, ?, 'none', 'none', 0, 0)
      `);

      const insertSentence = db.prepare(`
        INSERT INTO sentences (
          id, chapter_id, paragraph_index, sentence_index,
          text, tokens_json, analyzed_level
        ) VALUES (?, ?, ?, ?, ?, ?, 'none')
      `);

      db.exec('BEGIN');
      txStarted = true;

      insertBook.run(
        bookId,
        params.title.trim(),
        params.author.trim(),
        params.description.trim(),
        params.sourceType,
        coverPath,
        rawFilePath,
        params.levelTag ?? null,
        params.preprocessMode,
        params.chapters.length,
        totalWordCount
      );

      params.chapters.forEach((chapter, chapterIndex) => {
        const chapterId = crypto.randomUUID();
        insertChapter.run(
          chapterId,
          bookId,
          chapterIndex,
          chapter.title,
          chapter.rawText,
          chapter.wordCount
        );

        const sentences = buildChapterSentences(chapter.paragraphs);
        for (const sent of sentences) {
          insertSentence.run(
            crypto.randomUUID(),
            chapterId,
            sent.paragraphIndex,
            sent.sentenceIndex,
            sent.text,
            JSON.stringify(sent.tokens)
          );
        }
      });

      db.exec('COMMIT');
      txStarted = false;
    } catch (err) {
      if (txStarted) {
        try {
          db.exec('ROLLBACK');
        } catch {}
      }
      if (this.config.dbPath !== ':memory:') {
        try {
          fs.rmSync(path.join(this.config.booksDir, bookId), { recursive: true, force: true });
        } catch {}
      }
      throw err;
    }

    const detail = this.getBookDetail(bookId);
    if (!detail) {
      throw new Error('保存书籍后读取失败');
    }
    return detail;
  }

  importText(input: ImportTextInput): BookDetail {
    const isMarkdown = input.sourceType === 'md';
    const chapters = parsePlainTextToChapters(input.content, {
      isMarkdown,
      defaultTitle: input.title
    });

    return this.saveParsedBook({
      title: input.title,
      author: input.author ?? '',
      description: input.description ?? '',
      sourceType: input.sourceType,
      preprocessMode: input.preprocessMode,
      chapters,
      rawFile: {
        ext: isMarkdown ? '.md' : '.txt',
        data: Buffer.from(input.content, 'utf8')
      }
    });
  }

  async importFile(params: {
    filename: string;
    data: Buffer;
    title?: string;
    author?: string;
    preprocessMode?: PreprocessMode;
  }): Promise<BookDetail> {
    const ext = path.extname(params.filename).toLowerCase();
    const baseName = path.basename(params.filename, ext).trim() || 'Untitled Book';
    const preprocessMode = params.preprocessMode ?? 'none';

    if (ext === '.epub') {
      const parsed = await parseEpub(params.data, baseName);
      return this.saveParsedBook({
        title: params.title?.trim() || parsed.title || baseName,
        author: params.author?.trim() || parsed.author,
        description: parsed.description,
        sourceType: 'epub',
        preprocessMode,
        chapters: parsed.chapters,
        rawFile: { ext: '.epub', data: params.data },
        cover: parsed.cover
      });
    }

    if (ext === '.txt' || ext === '.md' || ext === '.markdown') {
      const isMarkdown = ext === '.md' || ext === '.markdown';
      const content = params.data.toString('utf8');
      const chapters = parsePlainTextToChapters(content, {
        isMarkdown,
        defaultTitle: params.title?.trim() || baseName
      });

      return this.saveParsedBook({
        title: params.title?.trim() || baseName,
        author: params.author?.trim() || '',
        description: '',
        sourceType: isMarkdown ? 'md' : 'txt',
        preprocessMode,
        chapters,
        rawFile: { ext: isMarkdown ? '.md' : '.txt', data: params.data }
      });
    }

    throw new Error('暂不支持该文件格式，目前支持 .epub、.txt 和 .md 文件');
  }

  seedSampleBook(): BookDetail {
    return this.importText({
      title: 'From Word-by-Word to Chunk Reading',
      author: 'ReadBook Editorial',
      description: '内置示例文章：体验英语意群阅读节奏与常见词组（如 meeting group、move forward）的连贯理解。',
      content: SAMPLE_BOOK_CONTENT,
      sourceType: 'md',
      preprocessMode: 'none',
      preprocessScope: 'all',
      preprocessChapterCount: 3
    });
  }

  listBooks(): BookSummary[] {
    const rows = this.dbCtx.db
      .prepare(
        `SELECT * FROM books
         ORDER BY COALESCE(last_read_at, created_at) DESC, created_at DESC`
      )
      .all() as unknown as BookRow[];

    return rows.map(mapBookRow);
  }

  getBookDetail(bookId: string): BookDetail | null {
    const bookRow = this.dbCtx.db
      .prepare('SELECT * FROM books WHERE id = ?')
      .get(bookId) as unknown as BookRow | undefined;

    if (!bookRow) return null;

    const chapterRows = this.dbCtx.db
      .prepare(
        `SELECT
           c.id, c.book_id, c.chapter_index, c.title, c.word_count,
           c.analysis_status, c.analysis_level, c.progress_paragraph, c.pre_reading_done,
           COALESCE(COUNT(DISTINCT s.paragraph_index), 0) AS paragraph_count,
           COALESCE(COUNT(s.id), 0) AS sentence_count
         FROM chapters c
         LEFT JOIN sentences s ON s.chapter_id = c.id
         WHERE c.book_id = ?
         GROUP BY c.id
         ORDER BY c.chapter_index ASC`
      )
      .all(bookId) as unknown as ChapterRow[];

    return {
      ...mapBookRow(bookRow),
      storyBible: safeParseJson<StoryBible>(bookRow.story_bible_json),
      chapters: chapterRows.map(mapChapterRow)
    };
  }

  getChapterContent(bookId: string, chapterIndex: number): ChapterContent | null {
    const bookRow = this.dbCtx.db
      .prepare('SELECT id, title, author, total_chapters FROM books WHERE id = ?')
      .get(bookId) as
      | { id: string; title: string; author: string; total_chapters: number }
      | undefined;

    if (!bookRow) return null;

    const chapterRow = this.dbCtx.db
      .prepare(
        `SELECT
           c.id, c.book_id, c.chapter_index, c.title, c.word_count,
           c.analysis_status, c.analysis_level, c.progress_paragraph, c.pre_reading_done,
           COALESCE(COUNT(DISTINCT s.paragraph_index), 0) AS paragraph_count,
           COALESCE(COUNT(s.id), 0) AS sentence_count
         FROM chapters c
         LEFT JOIN sentences s ON s.chapter_id = c.id
         WHERE c.book_id = ? AND c.chapter_index = ?
         GROUP BY c.id`
      )
      .get(bookId, chapterIndex) as unknown as ChapterRow | undefined;

    if (!chapterRow) return null;

    const sentenceRows = this.dbCtx.db
      .prepare(
        `SELECT * FROM sentences
         WHERE chapter_id = ?
         ORDER BY paragraph_index ASC, sentence_index ASC`
      )
      .all(chapterRow.id) as unknown as SentenceRow[];

    const paragraphMap = new Map<number, SentenceRecord[]>();
    for (const row of sentenceRows) {
      const record: SentenceRecord = {
        id: row.id,
        chapterId: row.chapter_id,
        paragraphIndex: Number(row.paragraph_index),
        sentenceIndex: Number(row.sentence_index),
        text: row.text,
        tokens: safeParseJson<string[]>(row.tokens_json) ?? [],
        aiChunks: safeParseJson<SentenceChunk[]>(row.ai_chunks_json),
        userChunks: safeParseJson<SentenceChunk[]>(row.user_chunks_json),
        activeChunkSource: row.active_chunk_source,
        phrases: safeParseJson<SentencePhrase[]>(row.phrases_json),
        translation: row.translation,
        grammar: safeParseJson<SentenceGrammar>(row.grammar_json),
        analyzedLevel: row.analyzed_level
      };
      const list = paragraphMap.get(record.paragraphIndex);
      if (list) {
        list.push(record);
      } else {
        paragraphMap.set(record.paragraphIndex, [record]);
      }
    }

    const paragraphs: ChapterParagraph[] = Array.from(paragraphMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([paragraphIndex, sentences]) => ({ paragraphIndex, sentences }));

    const glossary = loadCumulativeChapterGlossary(this.dbCtx.db, bookId, chapterIndex);

    return {
      book: {
        id: bookRow.id,
        title: bookRow.title,
        author: bookRow.author,
        totalChapters: Number(bookRow.total_chapters)
      },
      chapter: mapChapterRow(chapterRow),
      paragraphs,
      glossary
    };
  }

  updateBook(bookId: string, input: UpdateBookInput): BookDetail | null {
    const existing = this.dbCtx.db
      .prepare('SELECT id, title, author, description FROM books WHERE id = ?')
      .get(bookId) as
      | { id: string; title: string; author: string; description: string }
      | undefined;

    if (!existing) return null;

    this.dbCtx.db
      .prepare(
        `UPDATE books
         SET title = ?, author = ?, description = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(
        input.title ?? existing.title,
        input.author ?? existing.author,
        input.description ?? existing.description,
        bookId
      );

    return this.getBookDetail(bookId);
  }

  deleteBook(bookId: string): boolean {
    const result = this.dbCtx.db.prepare('DELETE FROM books WHERE id = ?').run(bookId);
    if (Number(result.changes) === 0) {
      return false;
    }

    if (this.config.dbPath !== ':memory:') {
      const safeDir = resolveContainedPath(this.config.booksDir, bookId);
      if (safeDir) {
        fs.rmSync(safeDir, { recursive: true, force: true });
      }
    }
    return true;
  }

  saveReadingProgress(bookId: string, chapterIndex: number, progressParagraph: number): boolean {
    const chapter = this.dbCtx.db
      .prepare('SELECT id FROM chapters WHERE book_id = ? AND chapter_index = ?')
      .get(bookId, chapterIndex) as { id: string } | undefined;

    if (!chapter) return false;

    this.dbCtx.db
      .prepare(
        `UPDATE chapters
         SET progress_paragraph = ?, updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(progressParagraph, chapter.id);

    this.dbCtx.db
      .prepare(
        `UPDATE books
         SET last_chapter_index = ?, last_read_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      )
      .run(chapterIndex, bookId);

    return true;
  }

  getCoverFile(bookId: string): { data: Buffer; contentType: string } | null {
    if (this.config.dbPath === ':memory:') return null;
    const row = this.dbCtx.db
      .prepare('SELECT cover_path FROM books WHERE id = ?')
      .get(bookId) as { cover_path: string | null } | undefined;

    if (!row?.cover_path) return null;
    const absPath = path.resolve(this.config.dataDir, row.cover_path);
    if (!isPathInsideDir(this.config.booksDir, absPath)) return null;
    if (!fs.existsSync(absPath)) return null;

    const ext = path.extname(absPath).toLowerCase();
    const contentType =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.gif'
            ? 'image/gif'
            : ext === '.svg'
              ? 'image/svg+xml'
              : 'image/jpeg';

    return {
      data: fs.readFileSync(absPath),
      contentType
    };
  }
}
