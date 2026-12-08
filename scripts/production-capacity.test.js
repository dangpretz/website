/* eslint-env node */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../static/production/index.html', import.meta.url), 'utf8');

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start !== -1 && end !== -1, `missing planner slice: ${startMarker}`);
  return source.slice(start, end);
}

function memoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

// Runs the planner's own rate, headcount, and label helpers. The in-page
// self-test sits behind the staff gate, so this is the suite that executes it.
function loadPlannerCapacity() {
  const rules = sliceBetween(
    html,
    'const BATCHES_PER_WORKER_BY_TYPE',
    'const SCHEDULE_LOOKAHEAD',
  );
  const labels = sliceBetween(
    html,
    'const fmtWorkerCount = (n) => {',
    'const _roleParam',
  );
  const workers = sliceBetween(
    html,
    'const getWorkers = (type, date) => {',
    '// saveWorkers updates',
  );
  const sandbox = {
    productionState: {},
    localStorage: memoryStorage(),
    isNaN(value) {
      // Match the planner's global isNaN, which coerces before the check.
      return Number.isNaN(Number(value));
    },
    Number,
    Math,
  };
  runInNewContext(
    `${rules}\n${labels}\n${workers}\n`
    + 'globalThis.api = { batchesPerWorker, getWorkers, fmtWorkerCount, productionState, localStorage };',
    sandbox,
  );
  return sandbox.api;
}

describe('production planner daily capacity', () => {
  const api = loadPlannerCapacity();

  it('shapes at 5 batches per dough person and keeps bfp at 8', () => {
    assert.equal(api.batchesPerWorker('shape'), 5);
    assert.equal(api.batchesPerWorker('bfp'), 8);
    assert.equal(api.batchesPerWorker('other'), 8);
    assert.equal(html.includes('const BATCHES_PER_WORKER ='), false);
    assert.equal(html.includes('const BATCHES_PER_WORKER  ='), false);
    assert.equal(html.includes('BATCHES_PER_WORKER  = 6'), false);
    assert.doesNotMatch(html, /workers \* BATCHES_PER_WORKER\b/);
    assert.equal((html.match(/workers \* batchesPerWorker\(type\)/g) || []).length, 2);
    assert.match(html, /isNaN\(stored\) \? 2 : stored/);
    assert.match(html, /const minVal\s*=\s*type === 'shape' \? 0 : 1/);
    assert.match(
      html,
      /parseFloat\(localStorage\.getItem\(`prod-\$\{type\}-workers-\$\{date\}`\)\)/,
    );
    assert.equal((html.match(/const step = type === 'shape' \? 0\.5 : 1;/g) || []).length, 2);
    assert.match(html, /Math\.round\(\(cur - step\) \* 2\) \/ 2/);
    assert.match(html, /Math\.round\(\(cur \+ step\) \* 2\) \/ 2/);
    assert.match(html, /Julia, Miriam, Gisela: 1\.0 every shift/);
    assert.match(
      html,
      /Marvin: 1\.0 Tue, 0\.5 on his midweek Wed\/Thu shift, 0 Sat \(bake\) and other days/,
    );
    assert.match(html, /Carlos, Denise: 0/);
    assert.match(html, /default of 2 shape workers \(10 batches\)/);
    assert.match(html, /sum of \(hours × role share\) \/ 8/);
  });

  it('prorates shape capacity and leaves the bfp day at 16 / 24 / 8', () => {
    const {
      batchesPerWorker, getWorkers, fmtWorkerCount, productionState, localStorage,
    } = api;
    const probe = '2099-06-15';
    const shapeKey = `prod-shape-workers-${probe}`;
    const bfpKey = `prod-bfp-workers-${probe}`;
    delete productionState[probe];
    localStorage.removeItem(shapeKey);
    localStorage.removeItem(bfpKey);

    assert.equal(getWorkers('shape', probe), 2);
    assert.equal(getWorkers('bfp', probe), 2);
    assert.equal(getWorkers('shape', probe) * batchesPerWorker('shape'), 10);
    assert.equal(getWorkers('bfp', probe) * batchesPerWorker('bfp'), 16);
    assert.equal(3 * batchesPerWorker('shape'), 15);
    assert.equal(3 * batchesPerWorker('bfp'), 24);
    assert.equal(1 * batchesPerWorker('shape'), 5);
    assert.equal(1 * batchesPerWorker('bfp'), 8);
    assert.equal(0 * batchesPerWorker('bfp'), 0);

    localStorage.setItem(shapeKey, '3');
    localStorage.setItem(bfpKey, '1');
    assert.equal(getWorkers('shape', probe), 3);
    assert.equal(getWorkers('shape', probe) * batchesPerWorker('shape'), 15);
    assert.equal(getWorkers('bfp', probe), 1);
    assert.equal(getWorkers('bfp', probe) * batchesPerWorker('bfp'), 8);

    productionState[probe] = { shapeWorkers: 2.5, bfpWorkers: 2 };
    assert.equal(getWorkers('shape', probe), 2.5);
    assert.equal(getWorkers('shape', probe) * batchesPerWorker('shape'), 12.5);

    delete productionState[probe];
    localStorage.setItem(shapeKey, '1.5');
    assert.equal(getWorkers('shape', probe), 1.5);
    localStorage.setItem(shapeKey, 'nope');
    assert.equal(getWorkers('shape', probe), 2);

    productionState[probe] = { shapeWorkers: 0, bfpWorkers: 0 };
    assert.equal(getWorkers('shape', probe), 0);
    assert.equal(getWorkers('bfp', probe), 1);
    assert.equal(getWorkers('bfp', probe) * batchesPerWorker('bfp'), 8);

    assert.equal(fmtWorkerCount(2), '2');
    assert.equal(fmtWorkerCount(2.5), '2.5');
    assert.equal(fmtWorkerCount(2.0), '2');
    assert.equal(fmtWorkerCount(1.5), '1.5');
  });
});
