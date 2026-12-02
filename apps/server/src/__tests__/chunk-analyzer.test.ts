import { describe, expect, it } from 'vitest';
import {
  alignChunksToTokens,
  alignPhrasesToTokens,
  buildLocalFallbackAnalysis,
  extractJsonObject
} from '../lib/chunk-analyzer.js';
import { tokenizeSentence } from '../lib/text-parser.js';
import { detectLocalPhrasesInTokens } from '../lib/local-phrases.js';

describe('AI Chunk & Phrase Analyzer Alignment', () => {
  it('strips think blocks and markdown fences when extracting JSON', () => {
    const raw = `<think>thinking...</think>\n\`\`\`json\n{"sentences":[{"id":"s1","chunks":[]}]}\n\`\`\``;
    const parsed = extractJsonObject<{ sentences: Array<{ id: string }> }>(raw);
    expect(parsed.sentences[0].id).toBe('s1');
  });

  it('aligns AI text chunks onto exact contiguous gap-free token ranges', () => {
    const sentence =
      'The meeting group decided to move forward with the new proposal, before the deadline.';
    const tokens = tokenizeSentence(sentence);

    const chunks = alignChunksToTokens(tokens, [
      { text: 'The meeting group', role: '主语', gloss: '这个会议小组' },
      { text: 'decided to move forward', role: '核心动作', gloss: '决定继续推进' },
      { text: 'with the new proposal', role: '方式对象', gloss: '这项新方案' },
      { text: 'before the deadline', role: '时间状语', gloss: '在截止日期前' }
    ]);

    expect(chunks.length).toBe(4);
    expect(chunks[0].start).toBe(0);
    expect(chunks[chunks.length - 1].end).toBe(tokens.length - 1);

    // Contiguous and gap-free
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].start).toBe(chunks[i - 1].end + 1);
    }

    // Comma attaches cleanly to 3rd chunk ("with the new proposal,")
    expect(tokens.slice(chunks[2].start, chunks[2].end + 1)).toEqual([
      'with',
      'the',
      'new',
      'proposal',
      ','
    ]);
  });

  it('aligns multi-word phrases like "meeting group" and "move forward" onto exact token spans', () => {
    const sentence =
      'In light of the deadline, the meeting group decided to move forward at once.';
    const tokens = tokenizeSentence(sentence);

    const phrases = alignPhrasesToTokens(
      tokens,
      [
        {
          text: 'meeting group',
          lemma: 'meeting group',
          type: '复合名词短语',
          meaning: '会议小组'
        },
        {
          text: 'move forward',
          lemma: 'move forward',
          type: '动词短语',
          meaning: '向前推进'
        }
      ],
      true
    );

    const texts = phrases.map((p) => p.text.toLowerCase());
    expect(texts).toContain('meeting group');
    expect(texts).toContain('move forward');
    // Local supplement should also catch "in light of" and "at once" without colliding
    expect(texts).toContain('in light of');
    expect(texts).toContain('at once');

    const mg = phrases.find((p) => p.lemma === 'meeting group')!;
    expect(tokens.slice(mg.start, mg.end + 1)).toEqual(['meeting', 'group']);
  });

  it('detects inflected local collocations and avoids splitting them in fallback chunking', () => {
    const sentence =
      'The meeting group pointed out that they lost track of time, yet moved forward anyway.';
    const tokens = tokenizeSentence(sentence);

    const local = detectLocalPhrasesInTokens(tokens);
    expect(local.map((p) => p.lemma)).toEqual(
      expect.arrayContaining(['meeting group', 'point out', 'lose track of', 'move forward'])
    );

    const fallback = buildLocalFallbackAnalysis({ id: 's1', text: sentence, tokens });
    // Ensure "meeting group" stays inside the same chunk
    const mg = local.find((p) => p.lemma === 'meeting group')!;
    const enclosing = fallback.chunks.find((c) => mg.start >= c.start && mg.end <= c.end);
    expect(enclosing).toBeDefined();
  });
});
