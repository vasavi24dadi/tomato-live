const AppError = require('../../utils/AppError');

/**
 * Every allowed order move. Anything not listed is rejected.
 * "Assigned to a rider" is not a status: the order stays READY while rider_id
 * is filled in. The payment webhook also performs PLACED -> ACCEPTED.
 */
const transitions = [
  { from: 'PLACED', to: 'ACCEPTED', by: ['restaurant'], needsPayment: true },
  { from: 'ACCEPTED', to: 'READY', by: ['restaurant'] },
  { from: 'READY', to: 'PICKED_UP', by: ['rider'] },
  { from: 'PICKED_UP', to: 'DELIVERED', by: ['rider'] },
  { from: 'PLACED', to: 'CANCELLED', by: ['customer', 'restaurant', 'admin'] },
  { from: 'ACCEPTED', to: 'CANCELLED', by: ['restaurant', 'admin'] },
  { from: 'READY', to: 'CANCELLED', by: ['admin'] },
];

/** Is this user one of the order's own people? */
function isParty(order, user) {
  switch (user.role) {
    case 'admin':
      return true;
    case 'customer':
      return order.customer_id === user.id;
    case 'restaurant':
      return order.restaurant_id === user.id;
    case 'rider':
      return order.rider_id === user.id;
    default:
      return false;
  }
}

/** Decide whether this user may move the order to `to`. */
function decide(order, user, to) {
  if (!isParty(order, user)) {
    throw user.role === 'rider'
      ? new AppError(
          'Only the rider assigned to this order can do this',
          403,
          'NOT_ASSIGNED_RIDER'
        )
      : new AppError('This is not your order', 403, 'FORBIDDEN');
  }

  // A retry of a move that already happened (or that payment performed) is harmless.
  if (
    order.status === to &&
    transitions.some((transition) => transition.to === to && transition.by.includes(user.role))
  ) {
    return { kind: 'unchanged' };
  }

  const transition = transitions.find(
    (candidate) => candidate.from === order.status && candidate.to === to
  );
  if (!transition) {
    const next = transitions
      .filter((candidate) => candidate.from === order.status)
      .map((candidate) => candidate.to);
    throw new AppError(
      `An order can't go from ${order.status} to ${to}` +
        (next.length ? `. From ${order.status} it can go to: ${next.join(', ')}` : ''),
      409,
      'ILLEGAL_TRANSITION'
    );
  }
  if (!transition.by.includes(user.role)) {
    throw new AppError(
      `Only ${transition.by.join(' or ')} can move an order to ${to} from ${order.status}`,
      403,
      'FORBIDDEN'
    );
  }
  if (transition.needsPayment && !order.paid_at) {
    throw new AppError('The order has not been paid yet', 409, 'PAYMENT_REQUIRED');
  }
  return { kind: 'move', transition };
}

module.exports = { transitions, isParty, decide };
