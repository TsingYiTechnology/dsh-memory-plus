/**
 * Default tuning values, in one place.
 *
 * Every number here decides *behaviour*, not just presentation, so none of them may live
 * as a literal inside a decision branch: the plugin's Config schema starts from these
 * defaults and the pure modules accept an overrides object. One table means the docs, the
 * settings form and the tests can never drift from the code.
 *
 * Units are stated per value. Thresholds are 0..1 unless named otherwise.
 */

/** Relevance gates: "does this entry count as a hit at all". */
export const RECALL_GATES = {
  /** BM25 score (0..1) an entry needs on its own. 0 accepts any lexical overlap. */
  minLexical: 0,
  /** Topic-name overlap (0..1) needed when there is no lexical evidence. */
  minTopic: 0,
  /** Also require the entry's topic wording to appear in the situation. */
  requireTopicMatch: false,
}

/** Ranking: weights must sum to 1; the score only orders the hits the gates let through. */
export const SCORE_WEIGHTS = {
  layer: 0.3,
  recency: 0.2,
  lexical: 0.25,
  confidence: 0.15,
  pinned: 0.05,
  topic: 0.05,
}

/** Combined-score floor applied after the relevance gates. */
export const RECALL_RANKING = {
  minScore: 0.35,
}

/** Trust of each memory layer (0..1), used as one input of the score. */
export const LAYER_WEIGHTS = {
  'user-rule': 0.95,
  'project-rule': 0.9,
  'project-note': 0.75,
  skill: 0.7,
  weekly: 0.55,
  daily: 0.45,
}

/**
 * Days until a layer's recency weight halves.
 *
 * 0 means "never decays". Infinity is the natural expression, but JSON Schema cannot hold
 * it, so the settings form would lose the default for the rule layers; 0 is the sentinel
 * and `recencyWeight` treats both the same way.
 */
export const HALF_LIFE_DAYS = {
  'user-rule': 0,
  'project-rule': 0,
  'project-note': 30,
  skill: 60,
  weekly: 60,
  daily: 3,
}

/** How much of the conversation shapes one recall. */
export const SITUATION = {
  /** Recent user messages folded into the situation text. */
  messages: 3,
  /** Characters of situation text kept (the tail). */
  chars: 1200,
  /** File paths lifted from the incoming messages. */
  files: 8,
}

/** Which journal files are hot enough for automatic recall (search always sees all). */
export const STORE_HOT = {
  dailyDays: 14,
  weeklyWeeks: 4,
}

/** Write gate thresholds. */
export const GATE_LIMITS = {
  /** Longest single fact, characters. */
  maxEntryChars: 280,
  /** Fraction of printable characters below which a fact is treated as garbage. */
  minPrintableRatio: 0.85,
  /** Character 3-gram repetition ratio that marks a fact as a loop. */
  maxRepetitionRatio: 0.45,
  /** Term-set Jaccard similarity above which a fact is a restatement of an existing one. */
  duplicateSimilarity: 0.9,
  /** Shortest repeated phrase (characters) that counts as repetition. */
  repetitionGram: 8,
  /** Shortest text inspected for repetition at all, characters. */
  repetitionMinChars: 24,
}

/** Distillation inputs and outputs. */
export const DISTILL_LIMITS = {
  /** Characters of transcript handed to the distiller. */
  transcriptChars: 6000,
  /** Longest fact the distiller may propose, characters. */
  maxFactChars: 160,
  /** Shortest turn worth judging, characters. */
  minTurnChars: 80,
  /** How long a considered turn stays de-duplicated, milliseconds. */
  handledTtlMs: 10 * 60 * 1000,
  /** Events scanned backwards to find the turn's own slice. */
  turnTailEvents: 40,
}

/** Handoff note shape. */
export const HANDOFF_LIMITS = {
  /** Bullets kept per segment. */
  itemsPerSegment: 8,
  /** Longest bullet, characters. */
  itemChars: 200,
  /** Messages folded into the "current state" segment. */
  recentMessages: 2,
  /** File paths carried into the references segment. */
  files: 8,
  /** Extra pressure (fraction of the context window) before another note is written. */
  minDeltaRatio: 0.05,
}

/** Reminder lookahead. */
export const REMINDER_LIMITS = {
  /** Hours ahead a session start surfaces reminders. */
  lookaheadHours: 24,
  /** Minutes before the deadline the scheduled task fires. */
  leadMinutes: 60,
}

/**
 * Relation discovery: how facts link into memories, topics and workspace relations.
 *
 * Every value here decides an edge, a community or a label, so none of them may be a
 * literal inside `lib/relations/*`. The defaults were validated against the real store;
 * see `docs/RELATION-DISCOVERY.md`.
 */
export const RELATION_LIMITS = {
  /** Share of facts a key may appear in before it is treated as background noise. */
  maxDfRatio: 0.2,
  /** Normalized overlap below which a pair never becomes an edge. */
  minEdgeScore: 0.15,
  /** Shared anchor keys a link needs before it asserts a relation. */
  minSharedKeys: 2,
  /** Inverted buckets larger than this are skipped: one key cannot assert a topic. */
  maxBucket: 30,
  /** Facts needed before a group counts as a topic. */
  minCommunitySize: 3,
  /** Label propagation ceiling, in rounds. */
  maxRounds: 20,
  /** Edge weight contributed by one shared phrase fragment. */
  gramWeight: 0.25,
  /** Ceiling on the phrase-fragment bonus added to an edge score. */
  maxGramBonus: 0.5,
  /** Share of a community that must mention a key for it to label the topic. */
  labelSupportRatio: 0.4,
  /** Floor applied to a gated key when it still names something in a label. */
  labelWeightFloor: 0.1,
  /** Label weight multiplier for identifier keys (file/cmd/cfg/sym). */
  labelIdentifierBoost: 1.15,
  /** Label weight multiplier for plain terms. */
  labelTermWeight: 0.85,
  /** Label weight multiplier for phrase fragments. */
  labelGramWeight: 0.4,
  /** Relations below this weight are not reported between workspaces. */
  minWorkspaceWeight: 0.2,
  /**
   * Shared anchors a SHARES_STACK relation needs. Measured: a workspace sharing one
   * generic term ("验证") with unrelated projects scored 0.33, above the weight floor.
   */
  minSharedAnchors: 2,
  /** Shortest Chinese term kept as an anchor. */
  minTermChars: 2,
  /** Shortest CJK run produced as a phrase fragment. */
  minGramRunChars: 4,
  /** Longest whitespace-delimited identifier accepted as a key. */
  maxIdentifierWords: 6,
}

/** Normalize a partial overrides object onto its defaults. */
export function withDefaults(defaults, overrides) {
  if (!overrides) return { ...defaults }
  const out = { ...defaults }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined || value === null) continue
    out[key] = value
  }
  return out
}
