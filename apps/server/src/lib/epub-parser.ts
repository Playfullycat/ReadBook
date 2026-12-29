import path from 'node:path';
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';
import { countWords, type ParsedChapter } from './text-parser.js';

export interface ParsedEpub {
  title: string;
  author: string;
  description: string;
  cover?: {
    data: Buffer;
    ext: string;
  };
  chapters: ParsedChapter[];
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
  trimValues: true
});

function toArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function extractXmlText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node).trim();
  }
  if (Array.isArray(node)) {
    return extractXmlText(node[0]);
  }
  if (node && typeof node === 'object') {
    const rec = node as Record<string, unknown>;
    if (typeof rec['#text'] === 'string' || typeof rec['#text'] === 'number') {
      return String(rec['#text']).trim();
    }
  }
  return '';
}

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
    mdash: '—',
    ndash: '–',
    hellip: '…',
    copy: '©',
    reg: '®',
    trade: '™'
  };

  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&([a-zA-Z]+);/g, (full, name) => named[name.toLowerCase()] ?? full);
}

function resolveZipPath(baseDir: string, href: string): string {
  const withoutHash = href.split('#')[0];
  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    decoded = withoutHash;
  }
  const joined = baseDir ? path.posix.join(baseDir, decoded) : decoded;
  return path.posix.normalize(joined).replace(/^\/+/, '');
}

function extractHtmlChapterContent(html: string): { heading: string | null; paragraphs: string[] } {
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  let body = bodyMatch ? bodyMatch[1] : html;

  // Strip non-content elements
  body = body
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Grab first heading as fallback chapter title
  let heading: string | null = null;
  const headingMatch = body.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
  if (headingMatch) {
    const cleanedHeading = decodeHtmlEntities(headingMatch[1].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (cleanedHeading.length > 0 && cleanedHeading.length <= 140) {
      heading = cleanedHeading;
    }
  }

  // Convert block boundaries to newlines
  const withBreaks = body
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|h[1-6]|li|blockquote|section|article|tr|td|th|caption|figcaption|dd|dt)>/gi, '\n\n')
    .replace(/<(?:p|div|h[1-6]|li|blockquote|td|th)[^>]*>/gi, '\n');

  const stripped = decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, ''));

  const paragraphs = stripped
    .split(/\n{2,}/)
    .map((block) => block.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0);

  // Drop duplicate first paragraph if it exactly matches extracted heading
  if (heading && paragraphs.length > 1 && paragraphs[0].toLowerCase() === heading.toLowerCase()) {
    paragraphs.shift();
  }

  return { heading, paragraphs };
}

function collectNcxTitles(
  navPoints: unknown,
  ncxDir: string,
  titleMap: Map<string, string>
): void {
  for (const point of toArray(navPoints) as Array<Record<string, unknown>>) {
    const label = extractXmlText((point.navLabel as Record<string, unknown> | undefined)?.text);
    const src = (point.content as Record<string, unknown> | undefined)?.['@_src'];
    if (label && typeof src === 'string') {
      const normalized = resolveZipPath(ncxDir, src);
      if (!titleMap.has(normalized)) {
        titleMap.set(normalized, label);
      }
    }
    if (point.navPoint) {
      collectNcxTitles(point.navPoint, ncxDir, titleMap);
    }
  }
}

function collectNavXhtmlTitles(
  navHtml: string,
  navDir: string,
  titleMap: Map<string, string>
): void {
  const linkRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(navHtml)) !== null) {
    const href = match[1];
    const label = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (href && label) {
      const normalized = resolveZipPath(navDir, href);
      if (!titleMap.has(normalized)) {
        titleMap.set(normalized, label);
      }
    }
  }
}

function extFromMediaType(mediaType: string | undefined, href: string): string {
  if (mediaType?.includes('png')) return '.png';
  if (mediaType?.includes('webp')) return '.webp';
  if (mediaType?.includes('gif')) return '.gif';
  if (mediaType?.includes('jpeg') || mediaType?.includes('jpg')) return '.jpg';
  const ext = path.posix.extname(href).toLowerCase();
  return ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(ext) ? ext : '.jpg';
}

const MAX_EPUB_ENTRIES = 5000;
const MAX_XML_BYTES = 4 * 1024 * 1024;
const MAX_CHAPTER_BYTES = 8 * 1024 * 1024;
const MAX_COVER_BYTES = 10 * 1024 * 1024;
const MAX_EPUB_TOTAL_BYTES = 120 * 1024 * 1024;
const MAX_SPINE_CHAPTERS = 600;

async function readZipEntryBounded(
  entry: JSZip.JSZipObject,
  maxBytes: number,
  overflowMessage: string
): Promise<Buffer> {
  if (maxBytes < 0) {
    throw new Error(overflowMessage);
  }
  return new Promise<Buffer>((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer') as NodeJS.ReadableStream & {
      destroy?: (error?: Error) => void;
    };
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      if (typeof stream.destroy === 'function') {
        stream.destroy();
      }
      reject(err);
    };

    stream.on('data', (chunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        fail(new Error(overflowMessage));
        return;
      }
      chunks.push(buf);
    });

    stream.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
  });
}

export async function parseEpub(buffer: Buffer, fallbackTitle = 'Untitled Book'): Promise<ParsedEpub> {
  const zip = await JSZip.loadAsync(buffer);
  if (Object.keys(zip.files).length > MAX_EPUB_ENTRIES) {
    throw new Error('EPUB 文件内条目数量超出安全上限 (5000)');
  }

  let extractedBytes = 0;
  const readBounded = async (
    entry: JSZip.JSZipObject,
    perEntryCap: number,
    overflowMessage: string
  ): Promise<Buffer> => {
    const remaining = MAX_EPUB_TOTAL_BYTES - extractedBytes;
    const data = await readZipEntryBounded(
      entry,
      Math.min(perEntryCap, remaining),
      overflowMessage
    );
    extractedBytes += data.byteLength;
    return data;
  };

  const containerEntry = zip.file('META-INF/container.xml');
  if (!containerEntry) {
    throw new Error('无效的 EPUB 文件：缺少 META-INF/container.xml');
  }

  const containerXml = (
    await readBounded(containerEntry, MAX_XML_BYTES, 'EPUB 内部 XML 文件体积超出安全上限 (4MB)')
  ).toString('utf8');
  const containerDoc = xmlParser.parse(containerXml) as Record<string, unknown>;
  const rootfiles = (
    (containerDoc.container as Record<string, unknown> | undefined)?.rootfiles as
      | Record<string, unknown>
      | undefined
  )?.rootfile;
  const firstRootfile = toArray(rootfiles)[0] as Record<string, unknown> | undefined;
  const opfPath = typeof firstRootfile?.['@_full-path'] === 'string'
    ? firstRootfile['@_full-path'].replace(/^\/+/, '')
    : '';

  if (!opfPath) {
    throw new Error('无效的 EPUB 文件：无法定位 OPF 包装清单');
  }

  const opfEntry = zip.file(opfPath);
  if (!opfEntry) {
    throw new Error(`无效的 EPUB 文件：找不到 ${opfPath}`);
  }

  const opfDir = path.posix.dirname(opfPath) === '.' ? '' : path.posix.dirname(opfPath);
  const opfXml = (
    await readBounded(opfEntry, MAX_XML_BYTES, 'EPUB OPF 清单体积超出安全上限 (4MB)')
  ).toString('utf8');
  const opfDoc = xmlParser.parse(opfXml) as Record<string, unknown>;
  const pkg = opfDoc.package as Record<string, unknown> | undefined;
  const metadata = (pkg?.metadata as Record<string, unknown> | undefined) ?? {};
  const manifestNode = (pkg?.manifest as Record<string, unknown> | undefined) ?? {};
  const spineNode = (pkg?.spine as Record<string, unknown> | undefined) ?? {};

  const title = extractXmlText(metadata.title) || fallbackTitle;
  const author = extractXmlText(metadata.creator) || '';
  const description = decodeHtmlEntities(
    extractXmlText(metadata.description).replace(/<[^>]+>/g, '')
  ).trim();

  // Build manifest map
  interface ManifestItem {
    id: string;
    href: string;
    mediaType: string;
    properties: string;
    fullPath: string;
  }

  const manifestById = new Map<string, ManifestItem>();
  for (const rawItem of toArray(manifestNode.item) as Array<Record<string, unknown>>) {
    const id = String(rawItem['@_id'] ?? '');
    const href = String(rawItem['@_href'] ?? '');
    const mediaType = String(rawItem['@_media-type'] ?? '');
    const properties = String(rawItem['@_properties'] ?? '');
    if (id && href) {
      manifestById.set(id, {
        id,
        href,
        mediaType,
        properties,
        fullPath: resolveZipPath(opfDir, href)
      });
    }
  }

  // Extract TOC titles (EPUB 3 nav + EPUB 2 ncx)
  const titleMap = new Map<string, string>();
  for (const item of manifestById.values()) {
    if (item.properties.split(/\s+/).includes('nav')) {
      const navEntry = zip.file(item.fullPath);
      if (navEntry) {
        const navHtml = (
          await readBounded(navEntry, MAX_XML_BYTES, 'EPUB 导航文件体积超出安全上限 (4MB)')
        ).toString('utf8');
        const navDir =
          path.posix.dirname(item.fullPath) === '.' ? '' : path.posix.dirname(item.fullPath);
        collectNavXhtmlTitles(navHtml, navDir, titleMap);
      }
    }
  }

  const ncxId = typeof spineNode['@_toc'] === 'string' ? spineNode['@_toc'] : '';
  const ncxItem =
    (ncxId ? manifestById.get(ncxId) : undefined) ||
    Array.from(manifestById.values()).find((i) => i.mediaType === 'application/x-dtbncx+xml');
  if (ncxItem) {
    const ncxEntry = zip.file(ncxItem.fullPath);
    if (ncxEntry) {
      const ncxXml = (
        await readBounded(ncxEntry, MAX_XML_BYTES, 'EPUB 目录文件体积超出安全上限 (4MB)')
      ).toString('utf8');
      const ncxDoc = xmlParser.parse(ncxXml) as Record<string, unknown>;
      const navMap = (ncxDoc.ncx as Record<string, unknown> | undefined)?.navMap as
        | Record<string, unknown>
        | undefined;
      const ncxDir =
        path.posix.dirname(ncxItem.fullPath) === '.' ? '' : path.posix.dirname(ncxItem.fullPath);
      collectNcxTitles(navMap?.navPoint, ncxDir, titleMap);
    }
  }

  // Extract optional cover image
  let cover: { data: Buffer; ext: string } | undefined;
  let coverItem = Array.from(manifestById.values()).find((i) =>
    i.properties.split(/\s+/).includes('cover-image')
  );
  if (!coverItem) {
    const metaNodes = toArray(metadata.meta) as Array<Record<string, unknown>>;
    const coverMeta = metaNodes.find((m) => m['@_name'] === 'cover');
    const coverId = typeof coverMeta?.['@_content'] === 'string' ? coverMeta['@_content'] : '';
    if (coverId) {
      coverItem = manifestById.get(coverId);
    }
  }
  if (!coverItem) {
    coverItem = Array.from(manifestById.values()).find(
      (i) => i.mediaType.startsWith('image/') && /cover/i.test(i.id + i.href)
    );
  }
  if (coverItem) {
    const coverEntry = zip.file(coverItem.fullPath);
    if (coverEntry) {
      const data = await readBounded(
        coverEntry,
        MAX_COVER_BYTES,
        'EPUB 封面图片体积超出安全上限 (10MB)'
      );
      if (data.length > 0) {
        cover = {
          data,
          ext: extFromMediaType(coverItem.mediaType, coverItem.href)
        };
      }
    }
  }

  const spineRefs = toArray(spineNode.itemref) as Array<Record<string, unknown>>;
  const chapters: ParsedChapter[] = [];
  const seenChapterPaths = new Set<string>();

  for (const ref of spineRefs) {
    if (chapters.length >= MAX_SPINE_CHAPTERS) break;
    const idref = String(ref['@_idref'] ?? '');
    const item = manifestById.get(idref);
    if (!item) continue;
    if (!/html|xml/i.test(item.mediaType) && !/\.(?:x?html?|xml)$/i.test(item.href)) {
      continue;
    }
    if (item.properties.split(/\s+/).includes('nav')) {
      continue;
    }
    if (seenChapterPaths.has(item.fullPath)) {
      continue;
    }
    seenChapterPaths.add(item.fullPath);

    const entry = zip.file(item.fullPath);
    if (!entry) continue;

    const html = (
      await readBounded(entry, MAX_CHAPTER_BYTES, 'EPUB 章节文件体积超出安全上限 (8MB)')
    ).toString('utf8');
    const { heading, paragraphs } = extractHtmlChapterContent(html);
    if (paragraphs.length === 0) continue;

    const rawText = paragraphs.join('\n\n');
    const wordCount = countWords(rawText);
    // Skip empty / single-symbol cover or divider pages
    if (wordCount < 3) continue;

    const chapterTitle =
      titleMap.get(item.fullPath) || heading || `Chapter ${chapters.length + 1}`;

    chapters.push({
      title: chapterTitle,
      paragraphs,
      rawText,
      wordCount
    });
  }

  if (chapters.length === 0) {
    throw new Error('未能从 EPUB 中提取到可读正文内容');
  }

  return {
    title,
    author,
    description,
    cover,
    chapters
  };
}
