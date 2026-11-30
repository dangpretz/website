import { applyShopClosure, resolveClosureDate } from './shop-closure-logic.js';

// Test hook: set window.__DPC_NOW to an ISO string before this module runs.
// eslint-disable-next-line no-underscore-dangle
applyShopClosure(document, resolveClosureDate(window.__DPC_NOW));
