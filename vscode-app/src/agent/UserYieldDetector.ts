/*
 * Copyright (c) 2026. Oleksii Lykov.
 *
 * Licensed under the MIT License.
 * SPDX-License-Identifier: MIT
 */

/**
 * UserYieldDetector — decides whether an assistant message should STOP the
 * autonomous loop and hand control back to the user (i.e. "wait for user input").
 *
 * Motivation
 * ----------
 * The previous heuristic was a single test: `/\?\s*$/.test(text)` — "does the
 * message end with a question mark?". That is unreliable in both directions:
 *
 *   FALSE POSITIVES (agent stalls when it should keep going):
 *     - "What if we used a Map instead of an array? Probably faster."  (rhetorical)
 *     - "Should I refactor this? Let me just do it."                   (self-answered)
 *     - Text ending in a URL or code like `foo?bar`                    (not a question)
 *
 *   FALSE NEGATIVES (agent keeps going when it should yield):
 *     - "Please confirm which provider to use."            (request, no '?')
 *     - "Let me know your preference.\nOptions: A or B."   (no trailing '?')
 *     - "Waiting for your input on the target branch."     (no '?')
 *
 * Strategy
 * --------
 * 1. Strip fenced code blocks, inline code, and URLs — questions inside them are
 *    not addressed to the user.
 * 2. Look at the *tail* of the message (last two non-empty lines), since a hand-
 *    off question is almost always at the end.
 * 3. Yield if EITHER:
 *      (a) a hand-off phrase appears ("let me know", "should I", "would you like", ...),
 *      (b) the last line is a genuine question (ends with '?' and has real words), or
 *      (c) the last line opens with an interrogative/modal word.
 */

/** Phrases that unambiguously ask the *user* for a decision or information. */
const HANDOFF_PHRASES: readonly string[] = [
  'let me know',
  'please confirm',
  'please provide',
  'please tell me',
  'please clarify',
  'please specify',
  'please choose',
  'your call',
  'your input',
  'your preference',
  'waiting for your',
  'await your',
  'awaiting your',
  'shall i',
  'should i',
  'would you like',
  'do you want',
  'would you prefer',
  'can you',
  'could you',
  'would you',
  'which one',
  'which do you',
  'what would you',
  'how would you like',
  'confirm before',
  'let me know if',
  'say the word',
  'point me',
  'tell me which',
  'over to you',
  "i'll pause here",
];

/** Settings-provided extra phrases (set at startup / on settings change). */
let _configuredPhrases: readonly string[] = [];

export function setUserYieldPhrases(phrases: readonly string[] | undefined | null): void {
  _configuredPhrases = (phrases ?? []).map((p) => p.toLowerCase().trim()).filter(Boolean);
}

/** Interrogative / modal words that mark a user-directed question when leading a line. */
const INTERROGATIVE_LEAD =
  /^(who|whom|whose|what|when|where|why|how|which|should|could|would|can|do|does|did|is|are|will|shall|may|any preference|preference)\b/i;

/**
 * Remove regions where a '?' is not a question to the user: fenced code blocks,
 * inline code, and URLs.
 */
function stripNonProse(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')   // fenced code
    .replace(/~~~[\s\S]*?~~~/g, ' ')   // alt fenced code
    .replace(/`[^`]*`/g, ' ')          // inline code
    .replace(/https?:\/\/\S+/g, ' ')   // URLs
    .replace(/\S+\?\S+/g, ' ')         // query strings like foo?bar=baz
    .trim();
}

/**
 * Returns true when the text is narration-of-intent — the model describes
 * what it "will do" or "intends" without emitting an actual tool call.
 * These patterns commonly cause the agent to stall in REASONING because
 * the completion logic (line 3053) thinks a prior tool call already satisfied
 * the requirement and ends the turn prematurely.
 *
 * Patterns matched (mirrors AgentStateMachine.TRIMMED PLAN_ONLY detection):
 *   - Starts with "I will"/"I'll"/"Let me"/"First, I"
 *   - Contains "calling ", "going to", "i need to", "i should", "plan"
 *   - Under 300 chars (short intent description rather than full answer)
 * @task:T34 @doc:changelog.md#fixed
 */
export function isNarrationOfIntent(trimmed: string): boolean {
  return trimmed.length < 300 && (
    /^(I will|I'll|Let me|First,? I)/i.test(trimmed) ||
    trimmed.toLowerCase().includes('calling ') ||
    trimmed.toLowerCase().includes('going to') ||
    trimmed.toLowerCase().includes('i need to') ||
    trimmed.toLowerCase().includes('i should') ||
    trimmed.toLowerCase().includes('plan')
  );
}

/**
 * Returns true when the assistant message should yield control back to the user
 * (stop the autonomous loop and wait for a reply).
 *
 * @param rawText The assistant's full text output for the turn.
 */
export function detectUserDirectedQuestion(
  rawText: string | undefined | null,
  extraPhrases?: readonly string[],
): boolean {
  if (!rawText) return false;

  const extra = extraPhrases && extraPhrases.length > 0 ? extraPhrases : _configuredPhrases;
  const phrases: readonly string[] =
    extra.length > 0
      ? [...HANDOFF_PHRASES, ...extra.map((p) => p.toLowerCase().trim()).filter(Boolean)]
      : HANDOFF_PHRASES;

  const prose = stripNonProse(rawText);
  if (!prose) return false;

  const lines = prose
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return false;

  const lastLine = lines[lines.length - 1];
  const tail = lines.slice(-2).join(' ').toLowerCase();

  // (a) Explicit hand-off phrase anywhere in the tail.
  if (phrases.some((p) => tail.includes(p))) {
    return true;
  }

  // (b) Last line is a genuine question: ends with '?' AND has real words.
  if (/\?\s*$/.test(lastLine)) {
    const wordChars = lastLine.replace(/[^A-Za-z0-9]/g, '').length;
    if (wordChars >= 3) {
      return true;
    }
  }

  // (c) Last line opens with an interrogative / modal word.
  if (INTERROGATIVE_LEAD.test(lastLine)) {
    return true;
  }

  return false;
}