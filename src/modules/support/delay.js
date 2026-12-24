const { FIND_RIDER_S, HANDOVER_S, REACH_RESTAURANT_S, rideS } = require('../orders/eta');

const DELAY_REASONS = [
  'NOT_LATE',
  'RESTAURANT_SLOW',
  'NO_RIDER_AVAILABLE',
  'OFFERS_IGNORED',
  'RIDER_SLOW',
  'RIDER_OFFLINE',
];

const GRACE_S = 2 * 60; // this close to the promise still counts as on time

function ms(value) {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * How late the order is or will be, and why: the stage that took the longest
 * beyond its plan. Plain code, so the same order always gets the same reason.
 */
function classifyDelay(order, seen, now = Date.now()) {
  const promised = ms(order.promised_at);
  const lateS = promised !== null && seen.expectedAt !== null ? (seen.expectedAt - promised) / 1000 : 0;
  if (lateS < GRACE_S) return { lateS: 0, reason: 'NOT_LATE' };

  // How far a stage went over its plan. A stage still running is measured until now.
  const over = (from, to, planS) => {
    const start = ms(from);
    if (start === null) return 0;
    const end = ms(to);
    return Math.max(0, ((end === null ? now : end) - start) / 1000 - planS);
  };

  const waitedS = over(order.ready_at, order.assigned_at, 0);
  const waiting = seen.ignoredS > waitedS / 2 ? 'OFFERS_IGNORED' : 'NO_RIDER_AVAILABLE';
  const riding = seen.riderSilent ? 'RIDER_OFFLINE' : 'RIDER_SLOW';
  const stages = [
    ['RESTAURANT_SLOW', over(order.accepted_at, order.ready_at, Number(order.prep_minutes) * 60)],
    [waiting, over(order.ready_at, order.assigned_at, FIND_RIDER_S)],
    [
      riding,
      over(order.assigned_at, order.picked_up_at, REACH_RESTAURANT_S) +
        over(
          order.picked_up_at,
          order.delivered_at,
          rideS(order.pickup, order.drop) + HANDOVER_S
        ),
    ],
  ];
  const [reason, lost] = stages.reduce((worst, stage) => (stage[1] > worst[1] ? stage : worst));
  if (lost > 0) return { lateS, reason };
  // No stage is over plan yet, but we already expect to be late.
  return {
    lateS,
    reason: order.assigned_at ? riding : order.ready_at ? waiting : 'RESTAURANT_SLOW',
  };
}

module.exports = { DELAY_REASONS, classifyDelay };
