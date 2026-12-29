import {
  chunksToSplitIndices,
  joinTokens,
  splitIndicesToChunks,
  type AiReasoningEffort,
  type BrokenPhraseWarning,
  type ChunkBoundaryDiff,
  type SentenceChunk,
  type SentencePhrase
} from '@readbook/shared';
import { createChatCompletion } from './ai-client.js';
import { extractJsonObject } from './chunk-analyzer.js';
import { detectLocalPhrasesInTokens } from './local-phrases.js';

export function formatTokensWithSlashes(tokens: string[], chunks: SentenceChunk[]): string {
  if (chunks.length === 0) return joinTokens(tokens);
  return chunks
    .map((c) => joinTokens(tokens.slice(c.start, c.end + 1)))
    .join(' / ');
}

export interface LocalChunkEvaluation {
  score: number;
  summary: string;
  brokenPhrases: BrokenPhraseWarning[];
  tips: string[];
  diffs: ChunkBoundaryDiff[];
  comparison: {
    exactMatches: number;
    userSplits: number;
    aiSplits: number;
  };
}

/**
 * Deterministic structural comparison between user chunk splits, AI reference chunks,
 * and phrase boundaries (detects broken collocations like "meeting / group").
 */
export function evaluateChunkSplits(params: {
  tokens: string[];
  userChunks: SentenceChunk[];
  aiChunks: SentenceChunk[];
  phrases: SentencePhrase[];
}): LocalChunkEvaluation {
  const userSplits = chunksToSplitIndices(params.userChunks);
  const aiSplits = chunksToSplitIndices(params.aiChunks);

  const userSet = new Set(userSplits);
  const aiSet = new Set(aiSplits);

  const localDetected = detectLocalPhrasesInTokens(params.tokens);
  const combinedPhrases: SentencePhrase[] = [...params.phrases];
  for (const lp of localDetected) {
    const overlaps = combinedPhrases.some((p) => !(lp.end < p.start || lp.start > p.end));
    if (!overlaps) {
      combinedPhrases.push(lp);
    }
  }

  const brokenPhrases: BrokenPhraseWarning[] = [];
  const brokenBoundaryMap = new Map<number, SentencePhrase>();

  for (const splitAfter of userSplits) {
    const broken = combinedPhrases.find(
      (p) => splitAfter >= p.start && splitAfter < p.end
    );
    if (broken) {
      brokenBoundaryMap.set(splitAfter, broken);
      if (!brokenPhrases.some((b) => b.phrase.toLowerCase() === broken.text.toLowerCase())) {
        brokenPhrases.push({
          phrase: broken.text,
          meaning: broken.meaning,
          reason: `切分落在词组 "${broken.text}"（${broken.meaning}）内部，建议作为一个整体意群阅读，避免拆散固定搭配。`
        });
      }
    }
  }

  const allBoundaries = Array.from(new Set([...userSplits, ...aiSplits])).sort((a, b) => a - b);
  const diffs: ChunkBoundaryDiff[] = [];
  let exactMatches = 0;

  for (const idx of allBoundaries) {
    const inUser = userSet.has(idx);
    const inAi = aiSet.has(idx);
    const broken = brokenBoundaryMap.get(idx);

    if (broken) {
      diffs.push({
        splitAfter: idx,
        status: 'breaks_phrase',
        brokenPhrase: broken.text
      });
    } else if (inUser && inAi) {
      exactMatches++;
      diffs.push({ splitAfter: idx, status: 'exact' });
    } else if (inUser) {
      diffs.push({ splitAfter: idx, status: 'user_only' });
    } else {
      diffs.push({ splitAfter: idx, status: 'ai_only' });
    }
  }

  let baseScore = 85;
  if (aiSplits.length === 0 && userSplits.length === 0) {
    baseScore = 100;
  } else if (aiSplits.length === 0 && userSplits.length > 0) {
    baseScore = Math.max(30, 92 - userSplits.length * 14);
  } else if (aiSplits.length > 0 && userSplits.length === 0) {
    baseScore = 40;
  } else if (aiSplits.length > 0) {
    const precision = userSplits.length > 0 ? exactMatches / userSplits.length : 0;
    const recall = exactMatches / aiSplits.length;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    // Allow reasonable alternative pauses (user_only that don't break phrases get partial credit)
    const harmlessExtra = diffs.filter((d) => d.status === 'user_only').length;
    const partialBonus = Math.min(18, harmlessExtra * 5);
    baseScore = Math.round(Math.min(100, f1 * 88 + 12 + partialBonus));
  }

  const penalty = brokenPhrases.length * 18;
  const score = Math.max(15, Math.min(100, baseScore - penalty));

  const tips: string[] = [];
  if (brokenPhrases.length > 0) {
    tips.push(
      `注意保护固定词组完整性：避免在 ${brokenPhrases.map((b) => `"${b.phrase}"`).join('、')} 内部停顿。`
    );
  }
  if (userSplits.length === 0 && params.tokens.length >= 10) {
    tips.push('长句可尝试在介词短语、从句引导词或核心动作前后切分，减轻瞬时记忆压力。');
  } else if (userSplits.length > aiSplits.length + 2) {
    tips.push('当前切分略细，容易回到逐词阅读节奏，可尝试把“冠词+形容词+名词”合并为更宽的意群。');
  } else if (exactMatches === aiSplits.length && brokenPhrases.length === 0) {
    tips.push('切分节奏非常自然，精准捕捉了句子的核心语义边界！');
  } else {
    tips.push('意群划分允许一定个性化节奏，只要不拆散固定搭配和修饰核心词，就是好切分。');
  }

  const summary =
    brokenPhrases.length > 0
      ? `整体匹配 ${exactMatches}/${aiSplits.length} 处参考边界，但有 ${brokenPhrases.length} 处拆散了固定词组，合并后读起来会更流畅。`
      : score >= 85
        ? `非常出色的意群切分！精准命中 ${exactMatches}/${aiSplits.length} 处参考边界，且完整保留了所有固定词组。`
        : `切分思路清晰（命中 ${exactMatches}/${aiSplits.length} 处参考边界），可对照 AI 切分微调较长或较碎的片段。`;

  return {
    score,
    summary,
    brokenPhrases,
    tips,
    diffs,
    comparison: {
      exactMatches,
      userSplits: userSplits.length,
      aiSplits: aiSplits.length
    }
  };
}

export async function enhanceCritiqueWithAi(params: {
  sentenceText: string;
  tokens: string[];
  userChunks: SentenceChunk[];
  aiChunks: SentenceChunk[];
  localEval: LocalChunkEvaluation;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort?: AiReasoningEffort;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}): Promise<{ score: number; summary: string; tips: string[]; brokenPhrases: BrokenPhraseWarning[] }> {
  const userFormatted = formatTokensWithSlashes(params.tokens, params.userChunks);
  const aiFormatted = formatTokensWithSlashes(params.tokens, params.aiChunks);

  const systemPrompt = `You are a supportive English Chunk Reading (意群阅读) coach for Chinese learners.
Compare the learner's chunking slashes ("/") with the reference chunking.
Note: Chunk reading allows flexible natural pauses — ONLY criticize a boundary if it breaks a tight phrase/collocation (e.g. "meeting / group", "look / forward to", "the / oak table") or creates overly choppy 1-word fragments.
Return STRICT JSON ONLY:
{
  "score": 0-100,
  "summary": "1-2句简明友好的中文总评",
  "brokenPhrases": [{ "phrase": "被误拆的词组", "reason": "简短解释" }],
  "tips": ["具体改进建议1", "具体改进建议2"]
}`;

  const userPrompt = [
    `Original sentence: ${params.sentenceText}`,
    `Learner chunking: ${userFormatted}`,
    `Reference chunking: ${aiFormatted}`,
    params.localEval.brokenPhrases.length > 0
      ? `Detected broken phrases: ${params.localEval.brokenPhrases.map((b) => b.phrase).join(', ')}`
      : 'No known fixed phrases broken.'
  ].join('\n');

  const completion = await createChatCompletion({
    baseUrl: params.baseUrl,
    apiKey: params.apiKey,
    model: params.model,
    reasoningEffort: params.reasoningEffort,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt }
    ],
    temperature: 0.3,
    timeoutMs: params.timeoutMs,
    responseFormatJson: true,
    fetchImpl: params.fetchImpl
  });

  const parsed = extractJsonObject<{
    score?: number;
    summary?: string;
    brokenPhrases?: Array<{ phrase?: string; reason?: string }>;
    tips?: string[];
  }>(completion.content);

  const aiBroken: BrokenPhraseWarning[] = Array.isArray(parsed.brokenPhrases)
    ? parsed.brokenPhrases
        .filter((b) => b && typeof b === 'object' && b.phrase && b.reason)
        .map((b) => ({ phrase: String(b.phrase).trim(), reason: String(b.reason).trim() }))
    : [];

  // Merge deterministic broken phrase detections with AI detections without duplicates
  const mergedBroken = [...params.localEval.brokenPhrases];
  for (const item of aiBroken) {
    if (!mergedBroken.some((b) => b.phrase.toLowerCase() === item.phrase.toLowerCase())) {
      mergedBroken.push(item);
    }
  }

  return {
    score:
      typeof parsed.score === 'number' && Number.isFinite(parsed.score)
        ? Math.max(0, Math.min(100, Math.round(parsed.score)))
        : params.localEval.score,
    summary: parsed.summary?.trim() || params.localEval.summary,
    tips:
      Array.isArray(parsed.tips) && parsed.tips.length > 0
        ? parsed.tips.map((t) => String(t).trim()).filter(Boolean).slice(0, 4)
        : params.localEval.tips,
    brokenPhrases: mergedBroken
  };
}

export { splitIndicesToChunks };
