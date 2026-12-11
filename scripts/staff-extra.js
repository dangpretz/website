// Extra / unscheduled batches on the crew phones.
//
// The row is a normal shape_done or bfp_done completion, so inventory
// counts it the same way as scheduled work. `extra: 1` inside the
// completion JSON is display-only: the phone lists those rows under
// today's work and undo writes the same amount back as a negative.
// Inventory reads sku and batches only, and does not write case_packed.

import { lotCodeFromDate } from './barcode-parse.js';

function readCompletions(row) {
  if (!row || !row.completions) return [];
  try {
    const parsed = JSON.parse(row.completions);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

// Net extra batches for one day, keyed by canonical SKU.
// Positive rows are saves. Negative rows are undos.
export function extraBatchesBySku(logs, { action, date, aliases = {} } = {}) {
  const totals = {};
  (Array.isArray(logs) ? logs : []).forEach((row) => {
    if (!row || row.action !== action || row.date !== date) return;
    readCompletions(row).forEach((entry) => {
      if (!entry || !entry.extra) return;
      const raw = String(entry.sku || '').trim();
      const sku = aliases[raw] || raw;
      if (!sku) return;
      totals[sku] = (totals[sku] || 0) + (Number(entry.batches) || 0);
    });
  });
  return totals;
}

function completionRow({
  action, date, sku, batches, workers, timeStamp, lot,
}) {
  const row = {
    action,
    date,
    completions: JSON.stringify([{
      sku,
      batches: Number(batches) || 0,
      extra: 1,
    }]),
    workers,
    timeStamp: timeStamp || new Date().toISOString(),
  };
  if (lot) row.lot = lot;
  return row;
}

// Dough extras join that day's dough lot (YYMMDD), same as logShapeBatches.
export function doughExtraLogRow({
  date, sku, batches, workers, timeStamp,
}) {
  return completionRow({
    action: 'shape_done',
    date,
    sku,
    batches,
    workers,
    timeStamp,
    lot: lotCodeFromDate(date),
  });
}

// Bake extras are bfp_done only. No case_packed row, no dough-lot field.
export function bakeExtraLogRow({
  date, sku, batches, workers, timeStamp,
}) {
  return completionRow({
    action: 'bfp_done',
    date,
    sku,
    batches,
    workers,
    timeStamp,
  });
}

export function boxesToBatches(boxes, caseSize, batchSize) {
  const count = Number(boxes) || 0;
  const perBox = Number(caseSize) || 0;
  const perBatch = Number(batchSize) || 0;
  if (count <= 0 || perBox <= 0 || perBatch <= 0) return 0;
  return (count * perBox) / perBatch;
}

export function pretzelsToBatches(pretzels, batchSize) {
  const count = Number(pretzels) || 0;
  const perBatch = Number(batchSize) || 0;
  if (count <= 0 || perBatch <= 0) return 0;
  return count / perBatch;
}
