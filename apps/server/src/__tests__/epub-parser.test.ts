import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { parseEpub } from '../lib/epub-parser.js';

async function buildMinimalEpub(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Chunk Reading Mastery</dc:title>
    <dc:creator>Elena Vance</dc:creator>
    <dc:description>A practical guide to English chunk reading.</dc:description>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`
  );

  zip.file(
    'OEBPS/toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np1" playOrder="1">
      <navLabel><text>1. Meeting the Group</text></navLabel>
      <content src="text/ch1.xhtml"/>
    </navPoint>
    <navPoint id="np2" playOrder="2">
      <navLabel><text>2. Moving Forward</text></navLabel>
      <content src="text/ch2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`
  );

  // Tiny 1x1 valid PNG bytes
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
  );
  zip.file('OEBPS/images/cover.png', tinyPng);

  zip.file(
    'OEBPS/text/ch1.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Ch1</title><style>body { color: black; }</style></head>
  <body>
    <h1>1. Meeting the Group</h1>
    <p>The meeting group arrived early &amp; greeted Dr. Lin.</p>
    <p>&ldquo;Let&rsquo;s read in chunks,&rdquo; she said.</p>
  </body>
</html>`
  );

  zip.file(
    'OEBPS/text/ch2.xhtml',
    `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <body>
    <h1>2. Moving Forward</h1>
    <p>They decided to move forward without looking up every single word.</p>
  </body>
</html>`
  );

  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('EPUB Parser', () => {
  it('parses metadata, TOC chapter titles, cover image, and decoded HTML entities', async () => {
    const epubBuffer = await buildMinimalEpub();
    const parsed = await parseEpub(epubBuffer);

    expect(parsed.title).toBe('Chunk Reading Mastery');
    expect(parsed.author).toBe('Elena Vance');
    expect(parsed.description).toBe('A practical guide to English chunk reading.');
    expect(parsed.cover?.ext).toBe('.png');
    expect(parsed.cover?.data.length).toBeGreaterThan(20);

    expect(parsed.chapters).toHaveLength(2);
    expect(parsed.chapters[0].title).toBe('1. Meeting the Group');
    expect(parsed.chapters[0].paragraphs).toEqual([
      'The meeting group arrived early & greeted Dr. Lin.',
      '“Let’s read in chunks,” she said.'
    ]);
    expect(parsed.chapters[1].title).toBe('2. Moving Forward');
    expect(parsed.chapters[1].paragraphs).toEqual([
      'They decided to move forward without looking up every single word.'
    ]);
  });

  it('deduplicates duplicate spine idrefs and rejects oversized decompressed chapter entries', async () => {
    const dupZip = await JSZip.loadAsync(await buildMinimalEpub());
    const opf = await dupZip.file('OEBPS/content.opf')!.async('string');
    dupZip.file(
      'OEBPS/content.opf',
      opf.replace('<itemref idref="ch1"/>', '<itemref idref="ch1"/><itemref idref="ch1"/>')
    );
    const dupParsed = await parseEpub(await dupZip.generateAsync({ type: 'nodebuffer' }));
    expect(dupParsed.chapters).toHaveLength(2);

    const bombZip = await JSZip.loadAsync(await buildMinimalEpub());
    bombZip.file(
      'OEBPS/text/ch1.xhtml',
      `<html><body><p>${'a'.repeat(9 * 1024 * 1024)}</p></body></html>`
    );
    const bombBuf = await bombZip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE'
    });
    await expect(parseEpub(bombBuf)).rejects.toThrow();
  });
});
