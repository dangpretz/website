// Rule/keyword reply intent. Classification uses subject, snippet, and
// body text in memory. Full bodies are never written to the CRM log.
//
// Priority (first match wins):
// 1. unsubscribe / stop
// 2. out-of-office
// 3. not interested
// 4. referral ("talk to Jane, jane@x.com")
// 5. not now, with an optional date ("check back in March")
// 6. samples
// 7. interested / pricing
//
// The worker writes the result onto log_comm as suggestion fields.
// It does not change account stage by itself. The CRM shows a one-click
// accept chip. LOG_ONLY / CRM_WRITES_ENABLED still gate every write.

import { addCalendarDays } from './dates.js';
import { ownMessageText } from './parse.js';

const MONTHS = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const INTENT_RULES = [
  {
    intent: 'unsubscribe',
    re: /\b(unsubscribe|stop emailing|remove me|do not contact|don't contact|opt[\s-]?out|take me off)\b/i,
    suggestedStage: 'lost',
    suggestedLostReason: 'Unsubscribe / stop',
    scoreBump: -30,
  },
  {
    intent: 'ooo',
    re: /\b(out of (the )?office|automatic reply|i am away|i'm away|away until|on vacation|limited access to email)\b/i,
    suggestedStage: '',
    scoreBump: 0,
  },
  {
    intent: 'not_interested',
    re: /\b(not interested|no thanks|no thank you|not a fit|we're all set|we are all set|please pass|we'?ll pass|we will pass|not at this time|already have a vendor)\b/i,
    suggestedStage: 'lost',
    suggestedLostReason: 'Not interested',
    scoreBump: -20,
  },
  {
    intent: 'referral',
    re: /\b(talk to|reach out to|contact|speak with|introduce you to)\b/i,
    suggestedStage: 'engaged',
    scoreBump: 4,
  },
  {
    intent: 'not_now',
    re: /\b(not now|check back|circle back|reach out in|follow up in|try (me|us) (again )?in|later this)\b/i,
    suggestedStage: 'lost',
    suggestedLostReason: 'Not now',
    scoreBump: 0,
  },
  {
    intent: 'samples',
    re: /\b(samples?|sampling|taste test|try a case|send a case)\b/i,
    suggestedStage: 'samples',
    scoreBump: 8,
  },
  {
    intent: 'pricing',
    re: /\b(pric(e|ing)|quote|cost|how much)\b/i,
    suggestedStage: 'negotiating',
    scoreBump: 8,
  },
  {
    intent: 'interested',
    re: /\b(interested|sounds good|let'?s talk|happy to|send more info|tell me more)\b/i,
    suggestedStage: 'engaged',
    scoreBump: 6,
  },
];

function pad(n) {
  return String(n).padStart(2, '0');
}

function ymd(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function parseMentionedDate(text, today) {
  const blob = String(text || '');
  const iso = blob.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];

  const slash = blob.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) {
    const month = Number(slash[1]);
    const day = Number(slash[2]);
    let year = slash[3] ? Number(slash[3]) : Number(String(today).slice(0, 4));
    if (year < 100) year += 2000;
    const candidate = ymd(year, month, day);
    if (!slash[3] && candidate < today) return ymd(year + 1, month, day);
    return candidate;
  }

  const named = blob.match(
    /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\b(?:\s+(\d{1,2}))?/i,
  );
  if (named) {
    const month = MONTHS[named[1].toLowerCase()];
    const day = named[2] ? Number(named[2]) : 1;
    const yearNow = Number(String(today).slice(0, 4));
    let candidate = ymd(yearNow, month, day);
    if (candidate < today) candidate = ymd(yearNow + 1, month, day);
    return candidate;
  }

  if (/\bnext week\b/i.test(blob)) return addCalendarDays(today, 7);
  if (/\bnext month\b/i.test(blob)) return addCalendarDays(today, 30);
  return '';
}

export function parseReferral(text) {
  const blob = String(text || '');
  const emailMatch = blob.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const nameMatch = blob.match(
    /\b(?:talk to|reach out to|contact|speak with|introduce you to)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/,
  );
  if (!emailMatch && !nameMatch) return null;
  return {
    referralName: nameMatch ? nameMatch[1] : '',
    referralEmail: emailMatch ? emailMatch[0].toLowerCase() : '',
  };
}

const OOO_SUBJECT = /^\s*(automatic reply|auto[\s-]?reply|autoreply|out of (the )?office|ooo)\b/i;
const OOO_OWN_TEXT = /\b(out of (the )?office|automatic reply|i am (currently )?away|i'm (currently )?away|away until|on vacation|limited access to email|i will be out)\b/i;

export function looksLikeOutOfOffice(subject, snippet, body, headers = {}) {
  if (OOO_SUBJECT.test(String(subject || ''))) return true;
  const own = ownMessageText(`${snippet || ''}\n${body || ''}`);
  if (OOO_OWN_TEXT.test(own)) return true;
  const autoSubmitted = String(headers['auto-submitted'] || '').toLowerCase();
  const autoHeader = (autoSubmitted && autoSubmitted !== 'no')
    || headers['x-autoreply']
    || headers['x-auto-response-suppress']
    || String(headers.precedence || '').toLowerCase() === 'auto_reply';
  // Auto-reply headers count only with OOO wording, so a delivery receipt
  // or a human note that mentions someone else's auto-reply is not OOO.
  return Boolean(autoHeader && /\b(out of (the )?office|away|vacation)\b/i.test(`${subject || ''} ${own}`));
}

export function isDeclineText(subject, snippet, body) {
  const own = ownMessageText(`${subject || ''}\n${snippet || ''}\n${body || ''}`);
  return /\b(not interested|we'?ll pass|we will pass|we'?ll have to pass|have to pass|no thanks|no thank you|not a fit|not at this time|already have a vendor|already have pretzels|going to hold off|hold off|don'?t have the space|do not have the space|not something we|decided to go|we'?re all set|we are all set|not opting|quit serving|will not be operating|do not have the correct|don'?t order|do not order|aren'?t doing|are not interested)\b/i.test(own);
}

export function classifyReplyIntent({
  subject = '', snippet = '', body = '', today,
} = {}) {
  const own = ownMessageText(`${snippet}\n${body}`);
  if (looksLikeOutOfOffice(subject, snippet, body)) {
    return {
      intent: 'ooo',
      suggestedStage: '',
      suggestedLostReason: '',
      scoreBump: 0,
      suggestedFollowUpDate: parseMentionedDate(`${subject} ${own}`, today),
      referralName: '',
      referralEmail: '',
      suggestionAccepted: 'false',
    };
  }
  const blob = `${subject} ${own}`;
  const rule = INTENT_RULES.find((r) => r.intent !== 'ooo' && r.re.test(blob));
  if (!rule) return null;

  const result = {
    intent: rule.intent,
    suggestedStage: rule.suggestedStage || '',
    suggestedLostReason: rule.suggestedLostReason || '',
    scoreBump: rule.scoreBump || 0,
    suggestedFollowUpDate: '',
    referralName: '',
    referralEmail: '',
    suggestionAccepted: 'false',
  };

  if (rule.intent === 'not_now' || rule.intent === 'ooo') {
    result.suggestedFollowUpDate = parseMentionedDate(blob, today);
  }
  if (rule.intent === 'referral') {
    const referral = parseReferral(blob);
    if (referral) {
      result.referralName = referral.referralName;
      result.referralEmail = referral.referralEmail;
    }
  }
  return result;
}

export function intentLogFields(classified) {
  if (!classified) return {};
  return {
    intent: classified.intent,
    suggestedStage: classified.suggestedStage,
    suggestedLostReason: classified.suggestedLostReason,
    scoreBump: String(classified.scoreBump),
    suggestedFollowUpDate: classified.suggestedFollowUpDate,
    referralName: classified.referralName,
    referralEmail: classified.referralEmail,
    suggestionAccepted: 'false',
  };
}

export const HOLD_AUTO_TASK_INTENTS = new Set([
  'not_now', 'ooo', 'not_interested', 'unsubscribe',
]);
