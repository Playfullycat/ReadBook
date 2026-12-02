import type {
  CefrLevel,
  VocabAssessmentItem,
  VocabAssessmentResult
} from '@readbook/shared';

export const VOCAB_ASSESSMENT_ITEMS: VocabAssessmentItem[] = [
  // A2 (~1,500 - 2,500)
  { id: 'a2-1', word: 'depend on', cefr: 'A2', samplePhrase: 'It depends on the weather.', meaning: '取决于；依赖' },
  { id: 'a2-2', word: 'schedule', cefr: 'A2', samplePhrase: 'check the meeting schedule', meaning: '日程表；安排' },
  { id: 'a2-3', word: 'improve', cefr: 'A2', samplePhrase: 'improve your reading speed', meaning: '提高；改善' },
  { id: 'a2-4', word: 'crowded', cefr: 'A2', samplePhrase: 'a crowded subway station', meaning: '拥挤的' },
  { id: 'a2-5', word: 'instead of', cefr: 'A2', samplePhrase: 'read chunks instead of single words', meaning: '而不是；代替' },

  // B1 (~3,500 - 4,800)
  { id: 'b1-1', word: 'take advantage of', cefr: 'B1', samplePhrase: 'take advantage of a rare opportunity', meaning: '充分利用' },
  { id: 'b1-2', word: 'efficient', cefr: 'B1', samplePhrase: 'an efficient workflow', meaning: '高效的' },
  { id: 'b1-3', word: 'hesitate', cefr: 'B1', samplePhrase: 'hesitate before replying', meaning: '犹豫；迟疑' },
  { id: 'b1-4', word: 'come up with', cefr: 'B1', samplePhrase: 'come up with a practical solution', meaning: '想出；提出' },
  { id: 'b1-5', word: 'consequence', cefr: 'B1', samplePhrase: 'face the consequences', meaning: '后果；结果' },

  // B2 (~5,500 - 7,000)
  { id: 'b2-1', word: 'in light of', cefr: 'B2', samplePhrase: 'in light of recent evidence', meaning: '鉴于；考虑到' },
  { id: 'b2-2', word: 'subtle', cefr: 'B2', samplePhrase: 'a subtle shift in tone', meaning: '微妙的；不易察觉的' },
  { id: 'b2-3', word: 'inevitable', cefr: 'B2', samplePhrase: 'an inevitable outcome', meaning: '不可避免的' },
  { id: 'b2-4', word: 'compelling', cefr: 'B2', samplePhrase: 'a compelling argument', meaning: '令人信服的；引人入胜的' },
  { id: 'b2-5', word: 'resilient', cefr: 'B2', samplePhrase: 'a resilient supply chain', meaning: '有韧性的；能迅速恢复的' },

  // C1 (~8,000 - 10,000)
  { id: 'c1-1', word: 'ubiquitous', cefr: 'C1', samplePhrase: 'ubiquitous smartphones', meaning: '无处不在的' },
  { id: 'c1-2', word: 'pragmatic', cefr: 'C1', samplePhrase: 'take a pragmatic approach', meaning: '务实的；实用主义的' },
  { id: 'c1-3', word: 'alleviate', cefr: 'C1', samplePhrase: 'alleviate cognitive overload', meaning: '缓解；减轻' },
  { id: 'c1-4', word: 'unprecedented', cefr: 'C1', samplePhrase: 'at an unprecedented pace', meaning: '史无前例的' },
  { id: 'c1-5', word: 'ambivalent', cefr: 'C1', samplePhrase: 'feel ambivalent about the change', meaning: '矛盾的；犹豫不决的' },

  // C2 (~11,000 - 14,000)
  { id: 'c2-1', word: 'ephemeral', cefr: 'C2', samplePhrase: 'ephemeral internet trends', meaning: '转瞬即逝的；短暂的' },
  { id: 'c2-2', word: 'perspicacious', cefr: 'C2', samplePhrase: 'a perspicacious observer', meaning: '敏锐的；有洞察力的' },
  { id: 'c2-3', word: 'obfuscate', cefr: 'C2', samplePhrase: 'obfuscate the real issue', meaning: '使模糊；刻意混淆' },
  { id: 'c2-4', word: 'equanimity', cefr: 'C2', samplePhrase: 'accept setbacks with equanimity', meaning: '镇定自若；泰然处之' },
  { id: 'c2-5', word: 'recalcitrant', cefr: 'C2', samplePhrase: 'a recalcitrant committee member', meaning: '顽固抗拒的；桀骜不驯的' }
];

const BAND_WEIGHTS: Record<CefrLevel, number> = {
  A2: 2000,
  B1: 2500,
  B2: 2500,
  C1: 2500,
  C2: 3000
};

export function scoreVocabAssessment(
  answers: Array<{ id: string; known: 'known' | 'fuzzy' | 'unknown' }>
): VocabAssessmentResult {
  const answerMap = new Map(answers.map((a) => [a.id, a.known]));
  const levels: CefrLevel[] = ['A2', 'B1', 'B2', 'C1', 'C2'];

  let weightedWords = 800; // Base A1 core vocabulary
  let knownCount = 0;

  const breakdown = levels.map((level) => {
    const items = VOCAB_ASSESSMENT_ITEMS.filter((it) => it.cefr === level);
    let score = 0;
    let levelKnown = 0;
    for (const item of items) {
      const ans = answerMap.get(item.id) ?? 'unknown';
      if (ans === 'known') {
        score += 1;
        levelKnown += 1;
        knownCount += 1;
      } else if (ans === 'fuzzy') {
        score += 0.45;
      }
    }
    const ratio = items.length > 0 ? score / items.length : 0;
    weightedWords += Math.round(ratio * BAND_WEIGHTS[level]);
    return {
      level,
      known: levelKnown,
      total: items.length
    };
  });

  const estimatedVocabSize = Math.max(1200, Math.min(13500, Math.round(weightedWords / 100) * 100));

  let recommendedCefr: CefrLevel = 'A2';
  if (estimatedVocabSize >= 10500) recommendedCefr = 'C2';
  else if (estimatedVocabSize >= 8000) recommendedCefr = 'C1';
  else if (estimatedVocabSize >= 5600) recommendedCefr = 'B2';
  else if (estimatedVocabSize >= 3400) recommendedCefr = 'B1';

  return {
    estimatedVocabSize,
    recommendedCefr,
    knownCount,
    totalCount: VOCAB_ASSESSMENT_ITEMS.length,
    breakdown
  };
}
