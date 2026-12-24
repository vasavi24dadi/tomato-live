const { emitOrder } = require('../../events');

const listeners = new Set();

/** Run `fn` after every committed status change. Returns an unsubscribe function. */
function onOrderChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Called only after commit; failing listeners never fail the request. */
async function emitOrderChange(change) {
  const results = await Promise.allSettled(
    [...listeners].map(async (fn) => fn(change))
  );
  for (const result of results) {
    if (result.status === 'rejected') {
      // Deliberately log only the error message; listener details may be internal.
      console.error('Order change listener failed:', result.reason?.message ?? 'unknown error');
    }
  }
  emitOrder(change.orderId);
}

module.exports = { onOrderChange, emitOrderChange };
