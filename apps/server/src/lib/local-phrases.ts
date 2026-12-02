import type { SentencePhrase } from '@readbook/shared';

interface LocalPhraseEntry {
  lemma: string;
  patterns: string[][];
  type: string;
  meaning: string;
  note?: string;
}

const RAW_LOCAL_PHRASES: Array<{
  lemma: string;
  variants?: string[];
  type: string;
  meaning: string;
  note?: string;
}> = [
  {
    lemma: 'meeting group',
    variants: ['meeting groups'],
    type: '复合名词短语',
    meaning: '会议小组；讨论组',
    note: '应作为整体名词短语理解，切勿拆分为“会议 + 小组”逐词直译。'
  },
  {
    lemma: 'working memory',
    type: '复合名词短语',
    meaning: '工作记忆；短时记忆',
    note: '认知心理学常见术语，指大脑暂时存储并处理信息的能力。'
  },
  {
    lemma: 'semantic chunk',
    variants: ['semantic chunks'],
    type: '复合名词短语',
    meaning: '语义意群；意义组块'
  },
  {
    lemma: 'meaning group',
    variants: ['meaning groups'],
    type: '复合名词短语',
    meaning: '意群；语义组'
  },
  {
    lemma: 'time frame',
    variants: ['time frames'],
    type: '复合名词短语',
    meaning: '时间框架；时间段'
  },
  {
    lemma: 'main idea',
    type: '复合名词短语',
    meaning: '主旨大意；核心思想'
  },
  {
    lemma: 'reading speed',
    type: '复合名词短语',
    meaning: '阅读速度'
  },
  {
    lemma: 'word list',
    variants: ['word lists'],
    type: '复合名词短语',
    meaning: '词汇表；单词表'
  },
  {
    lemma: 'move forward',
    variants: ['moves forward', 'moved forward', 'moving forward'],
    type: '动词短语',
    meaning: '向前推进；继续前进',
    note: '常与 with 连用，表示推进某项计划或工作。'
  },
  {
    lemma: 'point out',
    variants: ['points out', 'pointed out', 'pointing out'],
    type: '动词短语',
    meaning: '指出；指明'
  },
  {
    lemma: 'look up',
    variants: ['looks up', 'looked up', 'looking up'],
    type: '动词短语',
    meaning: '查阅（词典/资料）；抬头看'
  },
  {
    lemma: 'look forward to',
    variants: ['looks forward to', 'looked forward to', 'looking forward to'],
    type: '动词短语',
    meaning: '期待；盼望',
    note: 'to 为介词，后接名词或动名词（doing）。'
  },
  {
    lemma: 'take advantage of',
    variants: ['takes advantage of', 'took advantage of', 'taken advantage of', 'taking advantage of'],
    type: '固定搭配',
    meaning: '充分利用；借助'
  },
  {
    lemma: 'come up with',
    variants: ['comes up with', 'came up with', 'coming up with'],
    type: '动词短语',
    meaning: '想出（主意/办法）；提出'
  },
  {
    lemma: 'make sense of',
    variants: ['makes sense of', 'made sense of', 'making sense of'],
    type: '固定搭配',
    meaning: '理解；弄懂'
  },
  {
    lemma: 'make sense',
    variants: ['makes sense', 'made sense', 'making sense'],
    type: '固定搭配',
    meaning: '讲得通；有意义'
  },
  {
    lemma: 'lose track of',
    variants: ['loses track of', 'lost track of', 'losing track of'],
    type: '固定搭配',
    meaning: '失去……的线索；跟不上；忘记'
  },
  {
    lemma: 'keep track of',
    variants: ['keeps track of', 'kept track of', 'keeping track of'],
    type: '固定搭配',
    meaning: '记录；持续跟踪；掌握动态'
  },
  {
    lemma: 'burn through',
    variants: ['burns through', 'burned through', 'burnt through', 'burning through'],
    type: '动词短语',
    meaning: '迅速耗尽；烧光'
  },
  {
    lemma: 'break free from',
    variants: ['breaks free from', 'broke free from', 'broken free from', 'breaking free from'],
    type: '固定搭配',
    meaning: '挣脱；摆脱……的束缚'
  },
  {
    lemma: 'gather around',
    variants: ['gathers around', 'gathered around', 'gathering around'],
    type: '动词短语',
    meaning: '围拢在……周围'
  },
  {
    lemma: 'glance through',
    variants: ['glances through', 'glanced through', 'glancing through'],
    type: '动词短语',
    meaning: '快速浏览；粗略扫视'
  },
  {
    lemma: 'belong together',
    variants: ['belongs together', 'belonged together'],
    type: '固定搭配',
    meaning: '属于一体；天然搭配在一起'
  },
  {
    lemma: 'in light of',
    type: '介词短语',
    meaning: '鉴于；考虑到；根据'
  },
  {
    lemma: 'at the end of the day',
    type: '习语',
    meaning: '归根结底；说到底'
  },
  {
    lemma: 'in the long run',
    type: '介词短语',
    meaning: '从长远来看；长远而言'
  },
  {
    lemma: 'word by word',
    type: '固定搭配',
    meaning: '逐词地；一个词一个词地'
  },
  {
    lemma: 'one by one',
    type: '固定搭配',
    meaning: '逐个地；一个接一个地'
  },
  {
    lemma: 'little by little',
    type: '固定搭配',
    meaning: '一点一点地；逐渐地'
  },
  {
    lemma: 'at once',
    type: '介词短语',
    meaning: '同时；立刻'
  },
  {
    lemma: 'at first',
    type: '介词短语',
    meaning: '起初；一开始'
  },
  {
    lemma: 'at least',
    type: '介词短语',
    meaning: '至少'
  },
  {
    lemma: 'on their own',
    variants: ['on my own', 'on your own', 'on his own', 'on her own', 'on its own', 'on our own', 'on one\'s own'],
    type: '固定搭配',
    meaning: '独立地；靠自己'
  },
  {
    lemma: 'by the time',
    type: '连词短语',
    meaning: '到……的时候'
  },
  {
    lemma: 'instead of',
    type: '介词短语',
    meaning: '而不是；代替'
  },
  {
    lemma: 'such as',
    type: '介词短语',
    meaning: '例如；诸如'
  },
  {
    lemma: 'more than',
    type: '固定搭配',
    meaning: '超过；不止'
  },
  {
    lemma: 'in the middle of',
    type: '介词短语',
    meaning: '在……中间；正忙于'
  },
  {
    lemma: 'in terms of',
    type: '介词短语',
    meaning: '就……而言；在……方面'
  },
  {
    lemma: 'as a result of',
    type: '介词短语',
    meaning: '由于；作为……的结果'
  },
  {
    lemma: 'as a result',
    type: '固定搭配',
    meaning: '因此；结果'
  },
  {
    lemma: 'on the other hand',
    type: '固定搭配',
    meaning: '另一方面'
  },
  {
    lemma: 'in other words',
    type: '固定搭配',
    meaning: '换句话说'
  },
  {
    lemma: 'for instance',
    type: '固定搭配',
    meaning: '例如'
  },
  {
    lemma: 'for example',
    type: '固定搭配',
    meaning: '例如'
  },
  {
    lemma: 'carry out',
    variants: ['carries out', 'carried out', 'carrying out'],
    type: '动词短语',
    meaning: '执行；开展；实施'
  },
  {
    lemma: 'figure out',
    variants: ['figures out', 'figured out', 'figuring out'],
    type: '动词短语',
    meaning: '弄清楚；想明白；解决'
  },
  {
    lemma: 'end up',
    variants: ['ends up', 'ended up', 'ending up'],
    type: '动词短语',
    meaning: '最终落得；结果成为'
  },
  {
    lemma: 'deal with',
    variants: ['deals with', 'dealt with', 'dealing with'],
    type: '动词短语',
    meaning: '处理；应对'
  },
  {
    lemma: 'depend on',
    variants: ['depends on', 'depended on', 'depending on'],
    type: '动词短语',
    meaning: '取决于；依赖'
  },
  {
    lemma: 'focus on',
    variants: ['focuses on', 'focused on', 'focusing on'],
    type: '动词短语',
    meaning: '专注于；聚焦于'
  },
  {
    lemma: 'lead to',
    variants: ['leads to', 'led to', 'leading to'],
    type: '动词短语',
    meaning: '导致；通向'
  },
  {
    lemma: 'result in',
    variants: ['results in', 'resulted in', 'resulting in'],
    type: '动词短语',
    meaning: '造成；导致'
  },
  {
    lemma: 'pay off',
    variants: ['pays off', 'paid off', 'paying off'],
    type: '动词短语',
    meaning: '取得回报；奏效；还清'
  },
  {
    lemma: 'back down',
    variants: ['backs down', 'backed down', 'backing down'],
    type: '动词短语',
    meaning: '退让；让步；放弃立场'
  },
  {
    lemma: 'set up',
    variants: ['sets up', 'setting up'],
    type: '动词短语',
    meaning: '建立；搭建；安排'
  },
  {
    lemma: 'turn out',
    variants: ['turns out', 'turned out', 'turning out'],
    type: '动词短语',
    meaning: '结果是；证明是'
  },
  {
    lemma: 'stand out',
    variants: ['stands out', 'stood out', 'standing out'],
    type: '动词短语',
    meaning: '脱颖而出；显眼'
  },
  {
    lemma: 'bring about',
    variants: ['brings about', 'brought about', 'bringing about'],
    type: '动词短语',
    meaning: '引起；带来'
  },
  {
    lemma: 'give rise to',
    variants: ['gives rise to', 'gave rise to', 'given rise to', 'giving rise to'],
    type: '固定搭配',
    meaning: '引发；导致'
  },
  {
    lemma: 'take into account',
    variants: ['takes into account', 'took into account', 'taken into account', 'taking into account'],
    type: '固定搭配',
    meaning: '把……考虑在内'
  },
  {
    lemma: 'play a crucial role',
    variants: ['plays a crucial role', 'played a crucial role', 'play an important role', 'plays an important role', 'played an important role', 'play a key role'],
    type: '固定搭配',
    meaning: '发挥关键作用'
  },
  {
    lemma: 'due to',
    type: '介词短语',
    meaning: '由于；因为'
  },
  {
    lemma: 'rather than',
    type: '固定搭配',
    meaning: '而不是'
  },
  {
    lemma: 'as well as',
    type: '固定搭配',
    meaning: '以及；和……一样'
  },
  {
    lemma: 'in spite of',
    type: '介词短语',
    meaning: '尽管；不管'
  },
  {
    lemma: 'even though',
    type: '连词短语',
    meaning: '即使；尽管'
  },
  {
    lemma: 'as long as',
    type: '连词短语',
    meaning: '只要'
  },
  {
    lemma: 'get rid of',
    variants: ['gets rid of', 'got rid of', 'getting rid of'],
    type: '动词短语',
    meaning: '摆脱；除去'
  },
  {
    lemma: 'a handful of',
    type: '固定搭配',
    meaning: '少数；屈指可数的几个'
  },
  {
    lemma: 'stop dead in one\'s tracks',
    variants: ['stop dead in their tracks', 'stopped dead in their tracks', 'stop dead in his tracks', 'stop dead in her tracks', 'stop dead in my tracks'],
    type: '习语',
    meaning: '突然停住；戛然而止'
  }
];

function normalizeToken(token: string): string {
  return token.toLowerCase().replace(/^['"“‘(\[]+|['"”’)\],.;:!?]+$/g, '');
}

const COMPILED_LOCAL_PHRASES: LocalPhraseEntry[] = RAW_LOCAL_PHRASES.map((entry) => {
  const allForms = [entry.lemma, ...(entry.variants ?? [])];
  const patterns = allForms.map((f) => f.toLowerCase().split(/\s+/).filter(Boolean));
  return {
    lemma: entry.lemma,
    patterns,
    type: entry.type,
    meaning: entry.meaning,
    note: entry.note
  };
}).sort((a, b) => {
  const maxA = Math.max(...a.patterns.map((p) => p.length));
  const maxB = Math.max(...b.patterns.map((p) => p.length));
  return maxB - maxA;
});

/**
 * Matches curated high-frequency English phrases & collocations against tokenized sentence.
 * Prefers longest non-overlapping spans (e.g. "at the end of the day" before shorter sub-spans).
 */
export function detectLocalPhrasesInTokens(tokens: string[]): SentencePhrase[] {
  const norm = tokens.map(normalizeToken);
  const occupied = new Array<boolean>(tokens.length).fill(false);
  const found: SentencePhrase[] = [];

  for (const entry of COMPILED_LOCAL_PHRASES) {
    for (const pattern of entry.patterns) {
      if (pattern.length < 2 || pattern.length > tokens.length) continue;

      for (let i = 0; i <= tokens.length - pattern.length; i++) {
        let overlaps = false;
        let matches = true;

        for (let j = 0; j < pattern.length; j++) {
          if (occupied[i + j]) {
            overlaps = true;
            break;
          }
          if (norm[i + j] !== pattern[j]) {
            matches = false;
            break;
          }
        }

        if (!overlaps && matches) {
          for (let j = 0; j < pattern.length; j++) {
            occupied[i + j] = true;
          }
          found.push({
            start: i,
            end: i + pattern.length - 1,
            text: tokens.slice(i, i + pattern.length).join(' '),
            lemma: entry.lemma,
            type: entry.type,
            meaning: entry.meaning,
            note: entry.note
          });
        }
      }
    }
  }

  return found.sort((a, b) => a.start - b.start);
}
