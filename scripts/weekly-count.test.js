import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { doughAgeLine, missedBakeBannerText, openTabLine } from './planner-alerts.js';
import {
  WEEKLY_COUNT_DEFAULT_WEEKDAY,
  WEEKLY_COUNT_SKUS,
  countDateThisWeek,
  isWeeklyCountDay,
  lastCountText,
  parseCountWeekday,
  resolveWeeklyCountWeekday,
  spellCount,
  weeklyCountProgress,
  weeklyCountSnapshot,
} from './weekly-count.js';

describe('weekly count day', () => {
  it('defaults to Tuesday and accepts a configured day', () => {
    assert.equal(WEEKLY_COUNT_DEFAULT_WEEKDAY, 2);
    assert.equal(resolveWeeklyCountWeekday(null, null), 2);
    assert.equal(resolveWeeklyCountWeekday('jueves', null), 4);
    assert.equal(resolveWeeklyCountWeekday(null, 'friday'), 5);
    assert.equal(parseCountWeekday('nope'), null);
    assert.equal(isWeeklyCountDay('2026-12-08', 2), true);
    assert.equal(isWeeklyCountDay('2026-12-10', 2), false);
    assert.equal(countDateThisWeek('2026-12-10', 2), '2026-12-08');
  });
});

describe('weekly count copy', () => {
  it('spells cases and does not invent a number for the input', () => {
    assert.equal(spellCount({
      count: 24, caseSize: 12, lang: 'es', kind: 'pretzel',
    }), '2 cajas de 12 · 24 pretzels');
    assert.equal(spellCount({
      count: 12, caseSize: 12, lang: 'en', kind: 'pretzel',
    }), '1 case of 12 · 12 pretzels');
    assert.equal(spellCount({
      count: 45, caseSize: 0, lang: 'es', kind: 'dip',
    }), '45 vasos');
    assert.match(lastCountText({
      dateLabel: '12/3', dough: 96, frozen: 0, caseSize: 12, lang: 'es',
    }), /Último conteo 12\/3:/);
    assert.equal(weeklyCountSnapshot({
      sku: '10oz mustache', dough: null, frozen: null, onHand: null,
    }).coldFerment, 0);
  });

  it('lists skips and starts with mustache', () => {
    assert.equal(WEEKLY_COUNT_SKUS[0], '10oz mustache');
    assert.equal(WEEKLY_COUNT_SKUS.includes('3oz cheese dip'), true);
    assert.equal(WEEKLY_COUNT_SKUS.includes('7oz bootlegger'), false);
    const progress = weeklyCountProgress([
      {
        action: 'weekly_count_skip', sku: '10oz mustache', date: '2026-12-08', timeStamp: '2026-12-08T16:00:00.000Z',
      },
      {
        action: 'weekly_count',
        sku: '21oz mammoth pretzel',
        date: '2026-12-08',
        timeStamp: '2026-12-08T16:05:00.000Z',
        snapshots: JSON.stringify([{
          sku: '21oz mammoth pretzel', coldFerment: 16, frozen: 0, onHand: 0,
        }]),
      },
      {
        action: 'inventory',
        date: '2026-12-08',
        timeStamp: '2026-12-08T17:00:00.000Z',
        snapshots: JSON.stringify([{
          sku: '7oz plain', coldFerment: 1, frozen: 1, onHand: 0,
        }]),
      },
    ], '2026-12-07');
    assert.deepEqual(progress.skipped, ['10oz mustache']);
    assert.equal(progress.status['21oz mammoth pretzel'], 'counted');
    assert.equal(progress.status['7oz plain'], undefined);
  });
});

describe('production page wiring', () => {
  const page = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

  it('adds the banner, the age line, and the weekly count without the old discard wording', () => {
    assert.match(page, /data-log-missed-bake/);
    assert.match(page, /data-count-save/);
    assert.match(page, /data-missed-check/);
    assert.match(page, /Masa en el refri/);
    assert.match(page, /doughAgeLines\(\)/);
    assert.equal(page.includes('discard or use today'), false);
    assert.match(page, /planner-alerts.js/);
    assert.match(page, /weekly-count.js/);
  });
});

describe('crew banner copy', () => {
  it('is one line in Spanish, and English when toggled', () => {
    assert.equal(
      missedBakeBannerText({ skuName: 'mustache', customer: 'HandleBar', lang: 'es' }),
      '¿Horneaste mustache para HandleBar? Toca para anotarlo.',
    );
    assert.equal(
      missedBakeBannerText({ skuName: 'mustache', customer: 'HandleBar', lang: 'en' }),
      'Did you bake mustache for HandleBar? Tap to log it.',
    );
    assert.match(doughAgeLine({ skuName: 'mustache', ageDays: 7, lang: 'es' }), /Revisa la edad de la masa antes de hornear/);
    assert.match(doughAgeLine({ skuName: 'mustache', ageDays: 7, lang: 'en' }), /Check dough age before baking/);
    assert.match(openTabLine({ skuName: 'mustache', pretzels: 96, lang: 'es' }), /ya contados en un envío/);
  });
});
