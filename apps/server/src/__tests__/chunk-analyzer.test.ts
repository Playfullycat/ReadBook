import { describe, expect, it } from 'vitest';
import { joinTokens } from '@readbook/shared';
import {
  alignChunksToTokens,
  alignPhrasesToTokens,
  alignSingleSentenceAnalysis,
  analyzeSentencesBatchWithAi,
  buildLocalFallbackAnalysis,
  buildSingleSentenceDeepMessages,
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

    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].start).toBe(chunks[i - 1].end + 1);
    }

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
    const mg = local.find((p) => p.lemma === 'meeting group')!;
    const enclosing = fallback.chunks.find((c) => mg.start >= c.start && mg.end <= c.end);
    expect(enclosing).toBeDefined();

    const dialogue =
      '"In light of how human working memory works," Clara explained, "our brains hold few units."';
    const dialogueTokens = tokenizeSentence(dialogue);
    const dialogueFallback = buildLocalFallbackAnalysis({
      id: 's2',
      text: dialogue,
      tokens: dialogueTokens
    });
    expect(joinTokens(dialogueTokens.slice(dialogueFallback.chunks[0].start, dialogueFallback.chunks[0].end + 1))).toBe(
      '"In light of how human working memory works,"'
    );
    expect(joinTokens(dialogueTokens.slice(dialogueFallback.chunks[1].start, dialogueFallback.chunks[1].end + 1))).toBe(
      'Clara explained,'
    );
  });

  it('parses compact tuple JSON schema and automatically bisects batches when a multi-sentence call times out', async () => {
    const s1Text = 'The meeting group decided to move forward.';
    const s2Text = 'In light of the deadline, they stayed focused.';
    const batchSizesSeen: number[] = [];

    const mockFetch: typeof fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const userMsg = body.messages?.find((m) => m.role === 'user')?.content || '';
      const arr = JSON.parse(userMsg.slice(userMsg.lastIndexOf('\n[') + 1)) as Array<{
        id: string;
        text: string;
      }>;
      batchSizesSeen.push(arr.length);

      if (arr.length > 1) {
        const abortErr = new Error('The operation was aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }

      const item = arr[0];
      const compactPayload =
        item.text === s1Text
          ? {
              s: [
                {
                  id: item.id,
                  c: [
                    ['The meeting group', '这个会议小组', '主语'],
                    ['decided to move forward.', '决定继续推进', '谓语']
                  ],
                  p: [
                    ['meeting group', '会议小组', '复合名词'],
                    ['move forward', '向前推进', '动词短语']
                  ],
                  t: '这个会议小组决定继续推进。',
                  g: { sk: 'The meeting group decided to move forward.', pts: ['decide to do 结构'] }
                }
              ]
            }
          : {
              s: [
                {
                  id: item.id,
                  c: [
                    ['In light of the deadline,', '鉴于截止日期', '状语'],
                    ['they stayed focused.', '他们保持专注', '主句']
                  ],
                  p: [['in light of', '鉴于；考虑到', '介词短语']],
                  t: '鉴于截止日期临近，他们保持专注。',
                  g: { sk: 'they stayed focused', pts: ['in light of 引导原因状语'] }
                }
              ]
            };

      return new Response(
        JSON.stringify({
          model: 'mock-fast',
          choices: [{ message: { content: JSON.stringify(compactPayload) } }]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const resultMap = await analyzeSentencesBatchWithAi({
      sentences: [
        { id: 'uuid-1', text: s1Text, tokens: tokenizeSentence(s1Text) },
        { id: 'uuid-2', text: s2Text, tokens: tokenizeSentence(s2Text) }
      ],
      mode: 'deep',
      baseUrl: 'https://api.mock.local/v1',
      apiKey: 'sk-test',
      model: 'mock-fast',
      timeoutMs: 15000,
      fetchImpl: mockFetch
    });

    expect(batchSizesSeen).toEqual([2, 1, 1]);
    expect(resultMap.size).toBe(2);
    const r1 = resultMap.get('uuid-1')!;
    expect(r1.chunks.length).toBe(2);
    expect(r1.chunks[0].gloss).toBe('这个会议小组');
    expect(r1.chunks[0].role).toBe('主语');
    expect(r1.phrases.some((p) => p.text.toLowerCase() === 'meeting group')).toBe(true);
    expect(r1.translation).toBe('这个会议小组决定继续推进。');
    expect(r1.grammar?.skeleton).toContain('meeting group');

    const r2 = resultMap.get('uuid-2')!;
    expect(r2.phrases.some((p) => p.text.toLowerCase() === 'in light of')).toBe(true);
  });

  it('uses rich single-sentence deep grammar prompt and deduplicates skeleton from points', () => {
    const text = 'Remembering the spare key, Lin Hao knelt down and felt underneath the heavy flowerpot.';
    const tokens = tokenizeSentence(text);
    const [sys] = buildSingleSentenceDeepMessages({ id: 's-deep', text, tokens });
    expect(sys.content).toContain('2-5 concrete');
    expect(sys.content).not.toContain('<=25字');

    const aligned = alignSingleSentenceAnalysis(
      { id: 's-deep', text, tokens },
      {
        c: [[text, '想起备用钥匙，林浩蹲下在重花盆下摸索', '主干']],
        g: {
          sk: 'Lin Hao knelt down and felt underneath the flowerpot.',
          pts: [
            'Lin Hao knelt down and felt underneath the flowerpot.',
            'Remembering the spare key 为现在分词短语作原因状语，逻辑主语与主句主语 Lin Hao 一致。',
            'knelt down and felt 用并列一般过去时连续刻画动作。'
          ]
        }
      }
    );
    expect(aligned.grammar?.skeleton).toBe('Lin Hao knelt down and felt underneath the flowerpot.');
    expect(aligned.grammar?.points).toHaveLength(2);
  });

  it('keeps opening straight quotes attached to the following chunk and requires integer phrase indices', () => {
    const tokens = ['She', 'said', '"', 'Hello', 'world', '"', '.'];
    const chunks = alignChunksToTokens(tokens, [
      { text: 'She said', role: '主谓' },
      { text: 'Hello world', role: '引语' }
    ]);
    expect(chunks).toHaveLength(2);
    expect(tokens.slice(chunks[0].start, chunks[0].end + 1)).toEqual(['She', 'said']);
    expect(tokens.slice(chunks[1].start, chunks[1].end + 1)).toEqual([
      '"',
      'Hello',
      'world',
      '"',
      '.'
    ]);

    const phrases = alignPhrasesToTokens(
      tokens,
      [{ start: 1.5, end: 2.5, meaning: 'bad index' }],
      false
    );
    expect(phrases).toEqual([]);
  });
});
