// What's-new tour. Shown once per CRM version per user, reopenable from Help.

export function tourStorageKey(version, staffRef) {
  return `crm-tour-seen:${version}:${staffRef || 'anon'}`;
}

export function hasSeenTour(version, staffRef, storage = (typeof localStorage === 'undefined' ? null : localStorage)) {
  if (!storage) return false;
  return storage.getItem(tourStorageKey(version, staffRef)) === '1';
}

export function markTourSeen(version, staffRef, storage = (typeof localStorage === 'undefined' ? null : localStorage)) {
  if (!storage) return;
  storage.setItem(tourStorageKey(version, staffRef), '1');
}

export const TOUR_STEPS = [
  {
    title: 'Today is your starting list',
    body: 'Open tasks that are overdue or due today come first. Stale prospects are the ones with no recent touch, or no open task. Use Done, Snooze, or Log touch without leaving the list.',
  },
  {
    title: 'Hot leads',
    body: 'The top of Today shows the ten highest lead scores. Each score has chips that say why: venue, volume, local delivery, replies, season, and how fresh the last touch is. A hotel or convention resort is not treated as a ski resort unless the name has a ski signal.',
  },
  {
    title: 'Stages and Active review',
    body: 'Pipeline columns are Prospect, Contacted, Engaged, Samples, Negotiating, Active, and Lost / Not now. If a prospect already has confirmed deliveries, a review box lets you mark them Active. Nothing changes until you confirm.',
  },
  {
    title: 'Quick log and samples',
    body: 'On an account, Call, Text, Visit, Voicemail, and Sample drop log a touch in one tap. The Samples board tracks requested, sent, delivered, and feedback. A sample drop also creates a “How did the samples go?” task four days later.',
  },
  {
    title: 'Bulk actions and missing info',
    body: 'On Accounts, select several rows to set stage, owner, add a task, or close as Lost. The Fix missing info filter shows accounts without email, name, or phone. Creating a duplicate name warns you first.',
  },
  {
    title: 'Auto-logged email',
    body: 'When Gmail sync is on, sent and received mail shows on the account with an Auto badge, direction, subject, and a Gmail link. Later messages in the same thread stay on the account that thread first logged to. A short reply about timing still logs. A bounce is logged as bad email, and that account is not nudged. A reply on a likely duplicate account also stops the nudge. A shared domain such as Gmail or Sodexo does not. Invoice and payment mail does not get a nudge. Older notes that only have a summary still show.',
  },
  {
    title: 'Reply suggestions and templates',
    body: 'When a logged email has a detected intent, Today shows a one-click chip. Accepting it can set a stage, snooze a follow-up, or add a contact. Templates are starting points you copy into Gmail. The CRM never sends email.',
  },
  {
    title: 'Lookalikes',
    body: 'Today has a Lookalikes panel. It ranks prospects that look like your best Active customers: same venue type, area, or volume, and it names the SKUs those customers buy. It only suggests. It never changes a stage.',
  },
  {
    title: 'Your accounts on Today',
    body: 'Today shows accounts saved under your current staff id and your older numeric id. The staff directory is matched by email, or by the name Emery Gray when a row has no email. You do not need to reassign those older accounts to see them.',
  },
  {
    title: 'Active customer care',
    body: 'Today also flags Active accounts whose reorder gap is overdue, and accounts that only order one SKU. Those are care and upsell reminders, not automatic orders.',
  },
];
