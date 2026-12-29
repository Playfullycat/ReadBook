import { describe, expect, it } from 'vitest';
import { joinTokens } from '@readbook/shared';
import {
  parsePlainTextToChapters,
  splitSentences,
  tokenizeSentence
} from '../lib/text-parser.js';

describe('English Text Parser', () => {
  it('splits English sentences without breaking abbreviations, initials, or decimals', () => {
    const para =
      'Dr. Clara Lin met J. K. Smith at 9.30 a.m. in the U.S. office. "In light of the 3.14% gain, e.g. last quarter, we should move forward!" Did the meeting group agree? Yes.';
    const sentences = splitSentences(para);
    expect(sentences).toEqual([
      'Dr. Clara Lin met J. K. Smith at 9.30 a.m. in the U.S. office.',
      '"In light of the 3.14% gain, e.g. last quarter, we should move forward!"',
      'Did the meeting group agree?',
      'Yes.'
    ]);
  });

  it('tokenizes contractions, hyphenated words, abbreviations, and punctuation cleanly', () => {
    const sentence = `The well-known meeting group didn't back down, e.g., in U.S. markets.`;
    const tokens = tokenizeSentence(sentence);
    expect(tokens).toEqual([
      'The',
      'well-known',
      'meeting',
      'group',
      "didn't",
      'back',
      'down',
      ',',
      'e.g.',
      ',',
      'in',
      'U.S.',
      'markets',
      '.'
    ]);
    expect(joinTokens(tokens)).toBe(sentence);
  });

  it('auto-detects TXT chapters from Chapter headings', () => {
    const txt = `
Chapter 1: First Steps

The meeting group met on Monday.

Chapter 2: New Rhythm

They moved forward together.
    `;
    const chapters = parsePlainTextToChapters(txt, { isMarkdown: false });
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toBe('Chapter 1: First Steps');
    expect(chapters[1].title).toBe('Chapter 2: New Rhythm');
    expect(chapters[0].paragraphs).toEqual(['The meeting group met on Monday.']);
  });

  it('parses Markdown headings and strips inline formatting cleanly', () => {
    const md = `
# Part One

The **meeting group** decided to [move forward](https://example.com) with *chunk reading*.

## Part Two

It made \`sense\` right away.
    `;
    const chapters = parsePlainTextToChapters(md, { isMarkdown: true });
    expect(chapters).toHaveLength(2);
    expect(chapters[0].title).toBe('Part One');
    expect(chapters[0].paragraphs[0]).toBe(
      'The meeting group decided to move forward with chunk reading.'
    );
    expect(chapters[1].title).toBe('Part Two');
    expect(chapters[1].paragraphs[0]).toBe('It made sense right away.');
  });

  it('ignores markdown heading markers inside fenced code blocks', () => {
    const md = [
      '# Real Chapter',
      '',
      'Intro paragraph.',
      '',
      '```bash',
      '# shell comment should not split',
      'echo hi',
      '```',
      '',
      '~~~python',
      '## python comment should not split',
      'print("ok")',
      '~~~',
      '',
      '# Second Chapter',
      '',
      'Closing paragraph.'
    ].join('\n');

    const chapters = parsePlainTextToChapters(md, { isMarkdown: true });
    expect(chapters).toHaveLength(2);
    expect(chapters.map((c) => c.title)).toEqual(['Real Chapter', 'Second Chapter']);
  });
});
