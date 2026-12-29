// Client-side lead score, 0-100. Weights live in SCORE_WEIGHTS so they
// can be tuned without hunting through the CRM page.

import { denverToday, canonicalStage } from './sales-crm-workbench.js';

export const VENUE_TYPES = [
  { id: 'arena', label: 'Arena / stadium' },
  { id: 'ski', label: 'Ski resort' },
  { id: 'university', label: 'University / college' },
  { id: 'theater', label: 'Theater / cinema' },
  { id: 'bowling', label: 'Bowling / entertainment center' },
  { id: 'brewery', label: 'Brewery / taproom' },
  { id: 'bar', label: 'Bar / pub' },
  { id: 'restaurant', label: 'Restaurant' },
  { id: 'cafe', label: 'Cafe / coffee' },
  { id: 'grocery', label: 'Grocery / retail' },
  { id: 'caterer', label: 'Caterer / events' },
  { id: 'school', label: 'School district' },
  { id: 'chain', label: 'Chain / multi-unit' },
  { id: 'other', label: 'Other' },
];

export const SCORE_WEIGHTS = {
  volume: { S: 8, M: 16, L: 24 },
  venue: {
    arena: 12,
    ski: 12,
    university: 10,
    theater: 8,
    bowling: 8,
    brewery: 7,
    bar: 6,
    restaurant: 6,
    cafe: 4,
    grocery: 7,
    caterer: 7,
    school: 8,
    chain: 10,
    other: 4,
  },
  local: 16,
  nonlocal: 5,
  inboundRecent: 12,
  askedPricing: 8,
  askedSamples: 8,
  twoWayEach: 3,
  twoWayMax: 12,
  seasonal: 10,
  eventSoon: 8,
  freshnessFresh: 10,
  freshnessStale: 0,
  staleDays: 14,
};

const LOCAL_CITIES = [
  'salt lake', 'slc', 'ogden', 'provo', 'orem', 'layton', 'bountiful',
  'murray', 'sandy', 'draper', 'west jordan', 'south jordan', 'riverton',
  'herriman', 'lehi', 'american fork', 'pleasant grove', 'spanish fork',
  'springville', 'kaysville', 'farmington', 'clearfield', 'roy', 'syracuse',
  'centerville', 'north salt lake', 'woods cross', 'midvale', 'holladay',
  'cottonwood', 'taylorsville', 'kearns', 'magna', 'tooele', 'park city',
];

const SKI_SIGNAL = /\b(ski|mountain|snow|lift|snowbird|alta|brighton|solitude|deer valley|park city mountain|snowbasin|sundance)\b/i;
const HOTEL_OR_CONVENTION = /\b(hotel|convention|resort)\b/i;

const VENUE_KEYWORDS = [
  ['arena', /\b(arena|stadium|delta center|vivint|ballpark|ball park)\b/i],
  ['ski', SKI_SIGNAL],
  ['university', /\b(university|college|campus|byu|uvu|weber state|utah state)\b/i],
  ['theater', /\b(theater|theatre|cinema|megaplex|cinemark)\b/i],
  ['bowling', /\b(bowl|bowling|fat cats|entertainment)\b/i],
  ['brewery', /\b(brew\w*|taproom|tap room|beer)\b/i],
  ['bar', /\b(bar|pub|tavern|lounge)\b/i],
  ['cafe', /\b(cafe|coffee|espresso)\b/i],
  ['grocery', /\b(grocery|market|smith'?s|harmons)\b/i],
  ['caterer', /\b(cater|event)\b/i],
  ['school', /\b(school district|high school|elementary)\b/i],
  ['chain', /\b(chain|twisted sugar|corporate)\b/i],
  ['restaurant', /\b(restaurant|grill|kitchen|diner|bistro)\b/i],
];

export function guessVenueType(name) {
  const text = String(name || '');
  // "Resort" alone is not a ski signal. Hotel and convention resorts stay
  // out of ski unless the name also has a ski signal. There is no separate
  // hotel or convention venue type, so those names fall through.
  if (HOTEL_OR_CONVENTION.test(text) && !SKI_SIGNAL.test(text)) {
    const rest = VENUE_KEYWORDS.filter(([id]) => id !== 'ski');
    const hit = rest.find(([, re]) => re.test(text));
    return hit ? hit[0] : 'other';
  }
  const hit = VENUE_KEYWORDS.find(([, re]) => re.test(text));
  return hit ? hit[0] : 'other';
}

export function guessVolume(venueType) {
  if (['arena', 'ski', 'university', 'chain', 'school'].includes(venueType)) return 'L';
  if (['theater', 'bowling', 'grocery', 'caterer', 'brewery'].includes(venueType)) return 'M';
  return 'S';
}

export function extractZip(address) {
  const m = String(address || '').match(/\b(84\d{3})\b/);
  return m ? m[1] : '';
}

export function isLocalAccount(account) {
  const override = String((account && account.localOverride) || '').toLowerCase();
  if (override === 'local') return true;
  if (override === 'nonlocal' || override === 'non-local') return false;
  const address = String((account && account.address) || '').toLowerCase();
  const zip = extractZip(address);
  if (zip) {
    const n = Number(zip);
    // Wasatch Front ZIPs roughly Ogden (844) through Provo/Orem (846),
    // plus Salt Lake 841 and nearby 840.
    if (n >= 84001 && n <= 84199) return true;
    if (n >= 84301 && n <= 84499) return true;
    if (n >= 84601 && n <= 84606) return true;
  }
  return LOCAL_CITIES.some((city) => address.includes(city));
}

function monthOf(ymd) {
  return Number(String(ymd || '').slice(5, 7));
}

export function seasonalBoost(venueType, today) {
  const month = monthOf(today);
  if (venueType === 'ski' && (month >= 10 || month <= 2)) return true;
  if (['arena', 'bowling'].includes(venueType) && month >= 2 && month <= 5) return true;
  if (venueType === 'university' && ([8, 9, 1].includes(month))) return true;
  return false;
}

function daysBetween(fromYmd, toYmd) {
  if (!fromYmd || !toYmd) return Infinity;
  const a = new Date(`${fromYmd}T12:00:00Z`);
  const b = new Date(`${toYmd}T12:00:00Z`);
  return Math.floor((b - a) / 86400000);
}

function commBlob(comms) {
  return (comms || []).map((c) => `${c.subject || ''} ${c.summary || ''} ${c.snippet || ''}`).join(' ').toLowerCase();
}

export function scoreAccount(account, {
  comms = [], today = denverToday(), weights = SCORE_WEIGHTS,
} = {}) {
  const chips = [];
  let score = 0;
  const venueType = account.venueType || guessVenueType(account.name);
  const volume = account.estVolume || guessVolume(venueType);
  const venuePts = weights.venue[venueType] || weights.venue.other;
  const volPts = weights.volume[volume] || weights.volume.S;
  score += venuePts + volPts;
  chips.push(`${VENUE_TYPES.find((v) => v.id === venueType)?.label || venueType}`);
  chips.push(`Volume ${volume}`);

  const local = isLocalAccount(account);
  score += local ? weights.local : weights.nonlocal;
  chips.push(local ? 'Local delivery' : 'Distributor route');

  const accountComms = (comms || []).filter((c) => c.accountId === account.id)
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  const lastInbound = [...accountComms].reverse().find((c) => c.direction === 'in' || (!c.direction && c.type !== 'email'));
  if (lastInbound && daysBetween(lastInbound.date, today) <= 14) {
    score += weights.inboundRecent;
    chips.push('Recent reply');
  }
  const blob = commBlob(accountComms);
  if (/\b(pric(e|ing)|quote|cost)\b/.test(blob)) {
    score += weights.askedPricing;
    chips.push('Asked pricing');
  }
  if (/\bsamples?\b/.test(blob)) {
    score += weights.askedSamples;
    chips.push('Asked samples');
  }
  let twoWay = 0;
  for (let i = 1; i < accountComms.length; i += 1) {
    const prev = accountComms[i - 1].direction;
    const cur = accountComms[i].direction;
    if (prev && cur && prev !== cur) twoWay += 1;
  }
  if (twoWay) {
    score += Math.min(weights.twoWayMax, twoWay * weights.twoWayEach);
    chips.push(`${twoWay} two-way`);
  }

  if (seasonalBoost(venueType, today)) {
    score += weights.seasonal;
    chips.push('In season');
  }
  const eventDays = account.eventDate ? daysBetween(today, account.eventDate) : -1;
  if (eventDays >= 0 && eventDays <= 45) {
    score += weights.eventSoon;
    chips.push('Event soon');
  }

  const lastTouch = accountComms.length ? accountComms[accountComms.length - 1].date : '';
  if (lastTouch && daysBetween(lastTouch, today) <= 7) {
    score += weights.freshnessFresh;
    chips.push('Touched this week');
  } else if (!lastTouch || daysBetween(lastTouch, today) >= weights.staleDays) {
    chips.push('Going cold');
  }

  if (canonicalStage(account.status) === 'lost') score = Math.min(score, 15);
  score += Number(account.scoreBump) || 0;
  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score, chips, venueType, volume, local,
  };
}

export function hotLeads(accounts, comms, {
  today = denverToday(), limit = 10, repId, repIds, isAdmin,
} = {}) {
  const list = (accounts instanceof Map ? [...accounts.values()] : accounts || [])
    .filter((a) => canonicalStage(a.status) !== 'lost' && canonicalStage(a.status) !== 'active')
    .filter((a) => {
      if (isAdmin || (!repId && !(repIds && repIds.length))) return true;
      const ids = (repIds && repIds.length) ? repIds.map(String) : [String(repId)];
      return ids.includes(String(a.repId || ''));
    })
    .map((account) => ({ account, ...scoreAccount(account, { comms, today }) }))
    .sort((a, b) => b.score - a.score || a.account.name.localeCompare(b.account.name));
  return list.slice(0, limit);
}
