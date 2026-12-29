// Reply templates Emery copies into Gmail. Never auto-send.
// Talking points are limited to the owner-approved list.

export const TEMPLATE_INTENTS = [
  'interested', 'pricing', 'samples', 'not_now', 'ooo',
  'referral', 'not_interested', 'unsubscribe',
];

export const APPROVED_POINTS = [
  'DPC is an approved Sysco supplier.',
  'Ask the prospect to introduce DPC to their distributor rep so samples can be coordinated with that rep.',
  'Offer a short call about what makes DPC different and how other venues are doing.',
];

export const DEFAULT_TEMPLATES = {
  interested: 'Thanks for getting back to me. DPC is an approved Sysco supplier. If you introduce me to your distributor rep, we can coordinate samples with them. Happy to jump on a short call about what makes DPC different and how other venues are doing.',
  pricing: 'Thanks for asking about pricing. DPC is an approved Sysco supplier. If you introduce me to your distributor rep, we can coordinate samples with them. I can also do a short call about what makes DPC different and how other venues are doing.',
  samples: 'Happy to get samples moving. DPC is an approved Sysco supplier. Please introduce me to your distributor rep so we can coordinate samples with them. I can also do a short call about what makes DPC different and how other venues are doing.',
  not_now: 'Thanks for letting me know. I will check back on the date you mentioned. If a short call would help later, I can walk through what makes DPC different and how other venues are doing.',
  ooo: 'Thanks — I will follow up after you are back. DPC is an approved Sysco supplier, and I can coordinate samples with your distributor rep once you introduce us.',
  referral: 'Thanks for the introduction. I will reach out to them. DPC is an approved Sysco supplier, and a short call can cover what makes DPC different and how other venues are doing.',
  not_interested: 'Thanks for the clear answer. I will close this out on our side. If anything changes, we are an approved Sysco supplier and glad to help later.',
  unsubscribe: 'Understood. I will stop outreach. Sorry for the extra email.',
};

export function templateStorageKey(staffRef) {
  return `crm-reply-templates:${staffRef || 'anon'}`;
}

export function loadTemplates(staffRef, storage = (typeof localStorage === 'undefined' ? null : localStorage)) {
  const defaults = { ...DEFAULT_TEMPLATES };
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(templateStorageKey(staffRef));
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch (_) {
    return defaults;
  }
}

export function saveTemplates(staffRef, templates, storage = (typeof localStorage === 'undefined' ? null : localStorage)) {
  if (!storage) return;
  storage.setItem(templateStorageKey(staffRef), JSON.stringify(templates));
}

export function templateHasBannedOffer(text) {
  return /\b(bite|bites|free sample platter|taste test platter)\b/i.test(text || '');
}
