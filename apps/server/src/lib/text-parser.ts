export interface ParsedChapter {
  title: string;
  paragraphs: string[];
  rawText: string;
  wordCount: number;
}

export interface ParsedSentence {
  paragraphIndex: number;
  sentenceIndex: number;
  text: string;
  tokens: string[];
}

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'mt',
  'vs',
  'etc',
  'e.g',
  'i.e',
  'no',
  'fig',
  'vol',
  'eq',
  'rev',
  'gen',
  'col',
  'lt',
  'sgt',
  'capt',
  'gov',
  'sen',
  'rep',
  'jan',
  'feb',
  'mar',
  'apr',
  'aug',
  'sep',
  'sept',
  'oct',
  'nov',
  'dec',
  'inc',
  'ltd',
  'corp',
  'co',
  'dept',
  'univ',
  'a.m',
  'p.m',
  'u.s',
  'u.k',
  'u.n',
  'u.s.a',
  'ph.d',
  'b.c',
  'a.d'
]);

const CHAPTER_HEADING_PATTERNS = [
  /^(?:chapter|part|book|section|act)\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b(?:[\s:.\-—–].*)?$/i,
  /^(?:prologue|epilogue|preface|introduction|foreword|afterword)\s*(?:[:.\-—–].*)?$/i,
  /^第[零一二三四五六七八九十百千0-9]+[章节回部篇](?:\s+.*)?$/
];

const TOKEN_REGEX =
  /(?:\b[\p{L}]\.){2,}|(?:\$|£|€)?\d+(?:[.,]\d+)*(?:%|st|nd|rd|th|s)?|'[\p{L}\p{N}]+|[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*|\.\.\.|…|—|--|[^\s\p{L}\p{N}]/gu;

export function normalizeText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export function countWords(text: string): number {
  const matches = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu);
  return matches ? matches.length : 0;
}

export function tokenizeSentence(sentence: string): string[] {
  const matches = sentence.match(TOKEN_REGEX);
  if (!matches) return [];
  return matches.map((t) => (t === '--' ? '—' : t));
}

function endsWithAbbreviation(fragment: string): boolean {
  const trimmed = fragment.trimEnd();
  const match = trimmed.match(/([A-Za-z]+(?:\.[A-Za-z]+)*)\.$/);
  if (!match) return false;
  const candidate = match[1];
  const lower = candidate.toLowerCase();
  if (ABBREVIATIONS.has(lower)) return true;
  // Single capital initial like "J." or "K."
  if (/^[A-Z]$/.test(candidate)) return true;
  // Multi-dot initialism like "U.S." or "e.g."
  if (/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(candidate)) return true;
  return false;
}

/**
 * Splits an English paragraph into clean sentences without breaking abbreviations or decimals.
 */
export function splitSentences(paragraph: string): string[] {
  const clean = paragraph.replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const sentences: string[] = [];
  let start = 0;
  let i = 0;

  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '.' || ch === '?' || ch === '!' || ch === '…') {
      // Skip decimal numbers like 3.14
      if (
        ch === '.' &&
        i > 0 &&
        i + 1 < clean.length &&
        /\d/.test(clean[i - 1]) &&
        /\d/.test(clean[i + 1])
      ) {
        i++;
        continue;
      }

      // Consume consecutive terminal punctuation (e.g. "..." or "?!" )
      let endPunct = i;
      while (
        endPunct + 1 < clean.length &&
        (clean[endPunct + 1] === '.' ||
          clean[endPunct + 1] === '?' ||
          clean[endPunct + 1] === '!' ||
          clean[endPunct + 1] === '…')
      ) {
        endPunct++;
      }

      // Consume optional closing quotes / brackets immediately after punctuation
      let endPos = endPunct;
      while (
        endPos + 1 < clean.length &&
        /["”'’)\]}»]/.test(clean[endPos + 1])
      ) {
        endPos++;
      }

      const nextIdx = endPos + 1;
      const atEnd = nextIdx >= clean.length;
      const followedBySpace = !atEnd && /\s/.test(clean[nextIdx]);

      if (atEnd || followedBySpace) {
        const candidate = clean.slice(start, endPos + 1).trim();
        const isSingleDot = ch === '.' && endPunct === i;

        if (isSingleDot && !atEnd && endsWithAbbreviation(clean.slice(start, i + 1))) {
          i = endPos + 1;
          continue;
        }

        // For ellipsis followed by lowercase letter, keep in same sentence
        const isEllipsis = ch === '…' || (ch === '.' && endPunct > i);
        if (!atEnd && isEllipsis) {
          const rest = clean.slice(nextIdx).trimStart();
          if (rest && /^\p{Ll}/u.test(rest)) {
            i = endPos + 1;
            continue;
          }
        }

        if (candidate.length > 0) {
          sentences.push(candidate);
        }
        start = nextIdx;
        while (start < clean.length && /\s/.test(clean[start])) {
          start++;
        }
        i = start;
        continue;
      }
    }
    i++;
  }

  const tail = clean.slice(start).trim();
  if (tail.length > 0) {
    sentences.push(tail);
  }

  return sentences.length > 0 ? sentences : [clean];
}

export function buildChapterSentences(paragraphs: string[]): ParsedSentence[] {
  const result: ParsedSentence[] = [];
  paragraphs.forEach((para, paragraphIndex) => {
    const sentences = splitSentences(para);
    sentences.forEach((text, sentenceIndex) => {
      const tokens = tokenizeSentence(text);
      if (tokens.length > 0) {
        result.push({
          paragraphIndex,
          sentenceIndex,
          text,
          tokens
        });
      }
    });
  });
  return result;
}

function cleanMarkdownLine(text: string): string {
  return text
    .replace(/^#{1,6}\s+/, '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|\s)\*([^*]+)\*(?=\s|[.,!?;:]|$)/g, '$1$2')
    .replace(/(^|\s)_([^_]+)_(?=\s|[.,!?;:]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^>\s?/, '')
    .trim();
}

export function splitParagraphs(raw: string, isMarkdown = false): string[] {
  let normalized = normalizeText(raw);
  if (!normalized) return [];
  if (isMarkdown) {
    normalized = normalized.replace(/^```[\s\S]*?^```/gm, '').trim();
    if (!normalized) return [];
  }

  // Prefer double-newline paragraph breaks; if text has no double newlines, split by single line
  const rawBlocks = normalized.includes('\n\n')
    ? normalized.split(/\n{2,}/)
    : normalized.split('\n');

  const paragraphs: string[] = [];
  for (const block of rawBlocks) {
    if (isMarkdown && /^(?:---|___|\*\*\*|```)/.test(block.trim())) {
      continue;
    }
    const merged = block
      .split('\n')
      .map((line) => (isMarkdown ? cleanMarkdownLine(line) : line.trim()))
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (merged.length > 0) {
      paragraphs.push(merged);
    }
  }
  return paragraphs;
}

function isChapterHeadingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 100) return false;
  return CHAPTER_HEADING_PATTERNS.some((re) => re.test(trimmed));
}

function splitLongSingleChapter(paragraphs: string[], baseTitle: string): ParsedChapter[] {
  const totalWords = paragraphs.reduce((sum, p) => sum + countWords(p), 0);
  if (totalWords <= 3500) {
    const rawText = paragraphs.join('\n\n');
    return [
      {
        title: baseTitle,
        paragraphs,
        rawText,
        wordCount: totalWords
      }
    ];
  }

  const TARGET_WORDS_PER_SECTION = 2000;
  const chapters: ParsedChapter[] = [];
  let bucket: string[] = [];
  let bucketWords = 0;

  for (const para of paragraphs) {
    const w = countWords(para);
    if (bucket.length > 0 && bucketWords + w > TARGET_WORDS_PER_SECTION) {
      chapters.push({
        title: `Section ${chapters.length + 1}`,
        paragraphs: bucket,
        rawText: bucket.join('\n\n'),
        wordCount: bucketWords
      });
      bucket = [];
      bucketWords = 0;
    }
    bucket.push(para);
    bucketWords += w;
  }

  if (bucket.length > 0) {
    chapters.push({
      title: `Section ${chapters.length + 1}`,
      paragraphs: bucket,
      rawText: bucket.join('\n\n'),
      wordCount: bucketWords
    });
  }

  return chapters;
}

export function parsePlainTextToChapters(
  rawInput: string,
  options: { isMarkdown?: boolean; defaultTitle?: string } = {}
): ParsedChapter[] {
  const isMarkdown = options.isMarkdown ?? false;
  const defaultTitle = options.defaultTitle?.trim() || 'Chapter 1';
  const normalized = normalizeText(rawInput);
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const sections: Array<{ title: string; bodyLines: string[] }> = [];
  let currentTitle: string | null = null;
  let currentLines: string[] = [];
  let foundHeadings = 0;
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (isMarkdown) {
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!fenceChar) {
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (
          marker[0] === fenceChar &&
          marker.length >= fenceLen &&
          trimmed.slice(marker.length).trim() === ''
        ) {
          fenceChar = null;
          fenceLen = 0;
        }
        currentLines.push(line);
        continue;
      }
      if (fenceChar) {
        currentLines.push(line);
        continue;
      }
    }
    const mdHeadingMatch = isMarkdown ? trimmed.match(/^#{1,2}\s+(.+)$/) : null;
    const isHeading = Boolean(mdHeadingMatch) || (!isMarkdown && isChapterHeadingLine(trimmed));

    if (isHeading) {
      foundHeadings++;
      if (currentLines.some((l) => l.trim().length > 0)) {
        sections.push({
          title: currentTitle || defaultTitle,
          bodyLines: currentLines
        });
      }
      currentTitle = (mdHeadingMatch ? mdHeadingMatch[1] : trimmed).trim();
      currentLines = [];
    } else {
      currentLines.push(line);
    }
  }

  if (currentLines.some((l) => l.trim().length > 0)) {
    sections.push({
      title: currentTitle || defaultTitle,
      bodyLines: currentLines
    });
  }

  // If no meaningful chapter headings split the text, treat as single document (auto-chunked if huge)
  if (foundHeadings === 0 || sections.length <= 1) {
    const singleBody =
      sections.length === 1 ? sections[0].bodyLines.join('\n') : normalized;
    const singleTitle = sections.length === 1 ? sections[0].title : defaultTitle;
    const paragraphs = splitParagraphs(singleBody, isMarkdown);
    if (paragraphs.length === 0) return [];
    return splitLongSingleChapter(paragraphs, singleTitle);
  }

  const chapters: ParsedChapter[] = [];
  for (const sec of sections) {
    const paragraphs = splitParagraphs(sec.bodyLines.join('\n'), isMarkdown);
    if (paragraphs.length === 0) continue;
    const rawText = paragraphs.join('\n\n');
    chapters.push({
      title: sec.title,
      paragraphs,
      rawText,
      wordCount: countWords(rawText)
    });
  }

  return chapters;
}
