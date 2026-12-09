import { type ReturnNoteCategory } from './models.ts';

export type SuggestionConfidence = 'high' | 'medium' | 'low';

export interface NoteCategorySuggestion {
  category: ReturnNoteCategory;
  label: string;
  score: number;
  confidence: SuggestionConfidence;
  matchedKeywords: string[];
  reason: string;
}

export interface NoteCategoryAnalysis {
  suggestions: NoteCategorySuggestion[];
  topSuggestion: NoteCategorySuggestion | null;
  analyzedWordCount: number;
}

interface KeywordRule {
  phrase: string;
  weight: number;
  /** Optional regex override; defaults to word-boundary case-insensitive phrase match */
  pattern?: RegExp;
  /** If matched with negation prefix right before the keyword, suppress positive score */
  negationSensitive?: boolean;
  /** Category to nudge lightly if this keyword is explicitly negated */
  negatedFallbackCategory?: ReturnNoteCategory;
}

export const NOTE_CATEGORY_LABELS: Record<ReturnNoteCategory, string> = {
  general: 'General Note',
  override_approve: 'Override · Approve',
  override_deny: 'Override · Deny',
  escalation: 'Escalation',
};

const NEGATION_PREFIX_RE =
  /(?:^|[\s,.;:!?()'"-])(?:not|no|never|cannot|can't|cant|don't|dont|do\s+not|did\s+not|didn't|should\s+not|shouldn't|unable\s+to|refuse\s+to|refused\s+to|without)\s+$/i;

const CATEGORY_KEYWORD_RULES: Record<ReturnNoteCategory, readonly KeywordRule[]> = {
  override_approve: [
    { phrase: 'override approve', weight: 5 },
    { phrase: 'approve override', weight: 5 },
    { phrase: 'recommend approve', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'recommended approve', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'approve return', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'approve refund', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'safe to approve', weight: 5 },
    { phrase: 'release refund', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'release payout', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'issue refund', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'false positive', weight: 5 },
    { phrase: 'confirmed legitimate', weight: 5 },
    { phrase: 'verified legitimate', weight: 5 },
    { phrase: 'vip exception', weight: 5 },
    { phrase: 'courtesy exception', weight: 4 },
    { phrase: 'goodwill exception', weight: 4 },
    { phrase: 'goodwill approval', weight: 5 },
    { phrase: 'carrier scan error', weight: 4 },
    { phrase: 'weight scan error', weight: 4 },
    { phrase: 'carrier error', weight: 4 },
    { phrase: 'warehouse error', weight: 4 },
    { phrase: 'benign return', weight: 4 },
    { phrase: 'serial matches', weight: 4 },
    { phrase: 'item verified intact', weight: 4 },
    { phrase: 'clear flag', weight: 4 },
    { phrase: 'approve', weight: 3, pattern: /\bapprov(?:e|ed|ing|al)\b/gi, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'legitimate', weight: 3, pattern: /\blegit(?:imate)?\b/gi, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'authentic', weight: 3, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'genuine', weight: 3, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'intact', weight: 2, negationSensitive: true, negatedFallbackCategory: 'override_deny' },
    { phrase: 'goodwill', weight: 3 },
    { phrase: 'courtesy', weight: 2 },
    { phrase: 'vip', weight: 2 },
    { phrase: 'exception', weight: 2 },
  ],

  override_deny: [
    { phrase: 'override deny', weight: 5 },
    { phrase: 'deny override', weight: 5 },
    { phrase: 'recommend deny', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'recommended deny', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'deny return', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'deny refund', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'block refund', weight: 5 },
    { phrase: 'block payout', weight: 5 },
    { phrase: 'reject return', weight: 5 },
    { phrase: 'reject claim', weight: 4 },
    { phrase: 'decline refund', weight: 5 },
    { phrase: 'confirmed fraud', weight: 5 },
    { phrase: 'fraudulent return', weight: 5 },
    { phrase: 'serial mismatch', weight: 5, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'serial swap', weight: 5 },
    { phrase: 'serial number mismatch', weight: 5 },
    { phrase: 'serial does not match', weight: 5, pattern: /\bserial(?:\s+number)?\s+(?:does\s+not|doesn't|did\s+not|didn't)\s+match\b/gi },
    { phrase: 'counterfeit swap', weight: 5 },
    { phrase: 'counterfeit item', weight: 5 },
    { phrase: 'empty box', weight: 5 },
    { phrase: 'box arrived empty', weight: 5 },
    { phrase: 'brick in box', weight: 5 },
    { phrase: 'wrong item returned', weight: 4 },
    { phrase: 'item swapped', weight: 5 },
    { phrase: 'weight mismatch', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'receipt mismatch', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'pos mismatch', weight: 4 },
    { phrase: 'forged receipt', weight: 5 },
    { phrase: 'fake receipt', weight: 5 },
    { phrase: 'tags removed', weight: 4 },
    { phrase: 'worn item', weight: 4 },
    { phrase: 'double dip', weight: 4 },
    { phrase: 'chargeback abuse', weight: 4 },
    { phrase: 'quantity discrepancy', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'money order fraud', weight: 5 },
    { phrase: 'voided money order', weight: 5 },
    { phrase: 'gift card drain', weight: 5 },
    { phrase: 'deny', weight: 3, pattern: /\bden(?:y|ied|ying|ial)\b/gi, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'reject', weight: 3, pattern: /\breject(?:ed|ing|ion)?\b/gi, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'decline', weight: 3, pattern: /\bdeclin(?:e|ed|ing)\b/gi, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'counterfeit', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'fraudulent', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'fraud', weight: 3, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'wardrobing', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'tampered', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'forged', weight: 4, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'fake', weight: 3, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'swapped', weight: 3, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'stolen', weight: 3, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
    { phrase: 'mismatch', weight: 3, negationSensitive: true, negatedFallbackCategory: 'override_approve' },
  ],

  escalation: [
    { phrase: 'loss prevention', weight: 5 },
    { phrase: 'fraud operations', weight: 5 },
    { phrase: 'fraud ops', weight: 5 },
    { phrase: 'special investigations', weight: 5 },
    { phrase: 'organized retail crime', weight: 5 },
    { phrase: 'orc ring', weight: 5 },
    { phrase: 'fraud ring', weight: 5 },
    { phrase: 'law enforcement', weight: 5 },
    { phrase: 'police report', weight: 5 },
    { phrase: 'employee collusion', weight: 5 },
    { phrase: 'insider threat', weight: 5 },
    { phrase: 'money laundering', weight: 5 },
    { phrase: 'sar filing', weight: 5 },
    { phrase: 'compliance team', weight: 4 },
    { phrase: 'legal team', weight: 4 },
    { phrase: 'security team', weight: 4 },
    { phrase: 'chargeback team', weight: 4 },
    { phrase: 'manager review', weight: 4 },
    { phrase: 'supervisor review', weight: 4 },
    { phrase: 'senior analyst', weight: 4 },
    { phrase: 'suspend account', weight: 4 },
    { phrase: 'account suspension', weight: 4 },
    { phrase: 'ban account', weight: 4 },
    { phrase: 'linked accounts', weight: 3 },
    { phrase: 'further investigation', weight: 4 },
    { phrase: 'needs investigation', weight: 4 },
    { phrase: 'refer to lp', weight: 5 },
    { phrase: 'send to lp', weight: 5 },
    { phrase: 'escalate', weight: 4, pattern: /\bescalat(?:e|ed|ing|ion)\b/gi, negationSensitive: true },
    { phrase: 'collusion', weight: 4 },
    { phrase: 'structuring', weight: 4 },
    { phrase: 'fincen', weight: 5 },
    { phrase: 'subpoena', weight: 5 },
    { phrase: 'syndicate', weight: 4 },
    { phrase: 'siu', weight: 4 },
    { phrase: 'lp', weight: 3 },
    { phrase: 'urgent', weight: 2 },
    { phrase: 'supervisor', weight: 3 },
  ],

  general: [
    { phrase: 'called customer', weight: 4 },
    { phrase: 'contacted customer', weight: 4 },
    { phrase: 'emailed customer', weight: 4 },
    { phrase: 'left voicemail', weight: 4 },
    { phrase: 'awaiting response', weight: 4 },
    { phrase: 'waiting on customer', weight: 4 },
    { phrase: 'requested photos', weight: 4 },
    { phrase: 'requested receipt', weight: 4 },
    { phrase: 'requested proof', weight: 4 },
    { phrase: 'pending photos', weight: 4 },
    { phrase: 'pending inspection', weight: 3 },
    { phrase: 'checked tracking', weight: 3 },
    { phrase: 'tracking shows', weight: 3 },
    { phrase: 'in transit', weight: 3 },
    { phrase: 'awaiting carrier', weight: 3 },
    { phrase: 'shift handoff', weight: 4 },
    { phrase: 'note for shift', weight: 4 },
    { phrase: 'follow up', weight: 3, pattern: /\bfollow[\s-]?up\b/gi },
    { phrase: 'for record', weight: 3 },
    { phrase: 'for the record', weight: 3 },
    { phrase: 'monitoring', weight: 2 },
    { phrase: 'voicemail', weight: 3 },
    { phrase: 'fyi', weight: 3 },
  ],
};

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPhraseRegex(rule: KeywordRule): RegExp {
  if (rule.pattern) {
    return new RegExp(rule.pattern.source, rule.pattern.flags);
  }
  return new RegExp(`\\b${escapeRegExp(rule.phrase)}\\b`, 'gi');
}

function resolveConfidence(score: number): SuggestionConfidence {
  if (score >= 6) return 'high';
  if (score >= 3) return 'medium';
  return 'low';
}

function formatMatchedKeywordsReason(keywords: string[]): string {
  if (keywords.length === 0) return 'Keyword analysis match';
  const quoted = keywords.slice(0, 3).map((kw) => `"${kw}"`);
  return `Matched ${quoted.join(', ')}`;
}

/**
 * Analyzes typed or voice-dictated note text using deterministic keyword & phrase
 * rules with negation awareness and returns ranked note category suggestions.
 */
export function analyzeNoteCategorySuggestions(rawText: string): NoteCategoryAnalysis {
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (normalized.length < 3) {
    return {
      suggestions: [],
      topSuggestion: null,
      analyzedWordCount: 0,
    };
  }

  const analyzedWordCount = normalized.split(' ').filter(Boolean).length;

  const scores: Record<ReturnNoteCategory, number> = {
    general: 0,
    override_approve: 0,
    override_deny: 0,
    escalation: 0,
  };
  const matchedByCategory: Record<ReturnNoteCategory, string[]> = {
    general: [],
    override_approve: [],
    override_deny: [],
    escalation: [],
  };

  // Track character ranges claimed by multi-word phrases per category so
  // single-word sub-rules (e.g. "deny" inside "recommend deny") don't double-count.
  const claimedRanges: Record<ReturnNoteCategory, Array<[number, number]>> = {
    general: [],
    override_approve: [],
    override_deny: [],
    escalation: [],
  };

  const overlapsClaimed = (cat: ReturnNoteCategory, start: number, end: number): boolean =>
    claimedRanges[cat].some(([s, e]) => start < e && end > s);

  const addMatch = (
    cat: ReturnNoteCategory,
    weight: number,
    label: string,
    start: number,
    end: number
  ) => {
    scores[cat] += weight;
    claimedRanges[cat].push([start, end]);
    if (!matchedByCategory[cat].includes(label)) {
      matchedByCategory[cat].push(label);
    }
  };

  const categories: ReturnNoteCategory[] = [
    'escalation',
    'override_deny',
    'override_approve',
    'general',
  ];

  for (const cat of categories) {
    const rules = CATEGORY_KEYWORD_RULES[cat];
    for (const rule of rules) {
      const re = buildPhraseRegex(rule);
      let match: RegExpExecArray | null;
      while ((match = re.exec(normalized)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        if (overlapsClaimed(cat, start, end)) {
          continue;
        }

        const prefixWindow = normalized.slice(Math.max(0, start - 28), start);
        const isNegated = rule.negationSensitive && NEGATION_PREFIX_RE.test(prefixWindow);

        if (isNegated) {
          if (rule.negatedFallbackCategory) {
            const fallbackLabel = `negated "${rule.phrase}"`;
            if (!overlapsClaimed(rule.negatedFallbackCategory, start, end)) {
              addMatch(
                rule.negatedFallbackCategory,
                Math.min(3, rule.weight),
                fallbackLabel,
                start,
                end
              );
            }
          }
          break;
        }

        addMatch(cat, rule.weight, rule.phrase, start, end);
        break;
      }
    }
  }

  const priorityTieOrder: Record<ReturnNoteCategory, number> = {
    escalation: 4,
    override_deny: 3,
    override_approve: 2,
    general: 1,
  };

  const suggestions: NoteCategorySuggestion[] = categories
    .filter((cat) => scores[cat] >= 2)
    .map((cat) => {
      const matchedKeywords = matchedByCategory[cat].slice(0, 4);
      const score = scores[cat];
      return {
        category: cat,
        label: NOTE_CATEGORY_LABELS[cat],
        score,
        confidence: resolveConfidence(score),
        matchedKeywords,
        reason: formatMatchedKeywordsReason(matchedKeywords),
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return priorityTieOrder[b.category] - priorityTieOrder[a.category];
    })
    .slice(0, 3);

  return {
    suggestions,
    topSuggestion: suggestions[0] ?? null,
    analyzedWordCount,
  };
}
