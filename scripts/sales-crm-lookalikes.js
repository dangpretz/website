// Client-side lookalike ranking. Suggests only; never changes stage.

import { canonicalStage } from './sales-crm-workbench.js';
import {
  extractZip, guessVenueType, guessVolume, isLocalAccount,
} from './sales-crm-score.js';
import { skusFromDeliveries } from './sales-crm-care.js';

function venueOf(account) {
  return account.venueType || guessVenueType(account.name);
}

function volumeOf(account) {
  return account.estVolume || guessVolume(venueOf(account));
}

function areaKey(account) {
  const zip = extractZip(account.address || '');
  if (zip) return zip.slice(0, 3);
  return isLocalAccount(account) ? 'local' : 'other';
}

export function bestActiveCustomers(accounts, deliveriesFor, { limit = 5 } = {}) {
  const list = accounts instanceof Map ? [...accounts.values()] : (accounts || []);
  return list
    .filter((a) => canonicalStage(a.status) === 'active')
    .map((account) => {
      const deliveries = deliveriesFor(account) || [];
      const confirmed = deliveries.filter((d) => d && ['delivered', 'picked_up'].includes(d.status));
      return {
        account,
        orderCount: confirmed.length,
        skus: skusFromDeliveries(deliveries),
      };
    })
    .sort((a, b) => b.orderCount - a.orderCount || a.account.name.localeCompare(b.account.name))
    .slice(0, limit);
}

export function lookalikeProspects(accounts, deliveriesFor, { limit = 10 } = {}) {
  const exemplars = bestActiveCustomers(accounts, deliveriesFor, { limit: 5 });
  const list = accounts instanceof Map ? [...accounts.values()] : (accounts || []);
  const open = ['prospect', 'contacted', 'engaged', 'samples', 'negotiating'];
  const prospects = list.filter((a) => open.includes(canonicalStage(a.status)));

  return prospects.map((prospect) => {
    let best = null;
    exemplars.forEach((ex) => {
      const reasons = [];
      let score = 0;
      if (venueOf(prospect) === venueOf(ex.account)) {
        score += 4;
        reasons.push(`same venue type as ${ex.account.name}`);
      }
      if (areaKey(prospect) === areaKey(ex.account)) {
        score += 3;
        reasons.push(`same area as ${ex.account.name}`);
      }
      if (volumeOf(prospect) === volumeOf(ex.account)) {
        score += 2;
        reasons.push(`same volume ${volumeOf(prospect)} as ${ex.account.name}`);
      }
      if (score > 0 && ex.skus.length) {
        reasons.push(`${ex.account.name} buys ${ex.skus.join(', ')}`);
      }
      if (!best || score > best.score) {
        best = {
          score,
          similarTo: ex.account.name,
          reasons,
          skus: ex.skus,
        };
      }
    });
    return {
      account: prospect,
      score: best ? best.score : 0,
      similarTo: best ? best.similarTo : '',
      reasons: best ? best.reasons : [],
    };
  })
    .filter((row) => row.score > 0 && row.reasons.length)
    .sort((a, b) => b.score - a.score || a.account.name.localeCompare(b.account.name))
    .slice(0, limit);
}
