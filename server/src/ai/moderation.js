import { extractJson, generateText, isLlmConfigured } from './client.js';

const BLOCKED_WORDS = [
  'idiot',
  'moron',
  'stupid',
  'loser',
  'trash',
  'scum',
  'bastard',
  'bitch',
  'fuck',
  'fucking',
  'shit',
  'asshole',
  'slur',
  'hate',
  'kill',
  'die',
  'cheat',
  'cheater',
  'scam',
  'abuse',
  'retard',
  'cunt',
  'dick',
];

const BLOCKED_REGEX = new RegExp(`\\b(${BLOCKED_WORDS.join('|')})\\b`, 'i');

export function checkWordList(text) {
  const match = text.match(BLOCKED_REGEX);
  if (match) {
    return { allowed: false, reason: 'Abusive language is not allowed', source: 'wordlist' };
  }
  return { allowed: true, source: 'wordlist' };
}

/**
 * Checks chat message moderation: fast word-list first, then AI check when configured.
 * If the AI times out or fails, falls back safely to the word-list verdict.
 */
export async function moderateMessage(text) {
  const fallback = checkWordList(text);
  if (!fallback.allowed) return fallback;

  if (!isLlmConfigured()) return fallback;

  const raw = await generateText({
    system:
      'You moderate live cricket fan chat. Reply ONLY with JSON: {"allow":true} or {"allow":false,"reason":"short reason"}. Block harassment, hate speech, threats, profanity, slurs, or spam. Allow friendly banter and cheering.',
    prompt: text,
    maxTokens: 50,
    temperature: 0,
  });

  const parsed = extractJson(raw);
  if (parsed && typeof parsed.allow === 'boolean') {
    return {
      allowed: parsed.allow,
      reason: parsed.allow ? undefined : parsed.reason || 'Message flagged by moderation',
      source: 'ai',
    };
  }

  return fallback;
}
