// Rough ETA model shared by tracking and support answers. Straight-line
// distance with a 30% road factor at a steady 25 km/h.
const ROAD_FACTOR = 1.3;
const METRES_PER_S = 25000 / 3600;
const FIND_RIDER_S = 2 * 60;
const REACH_RESTAURANT_S = 3 * 60;
const HANDOVER_S = 2 * 60;
const ALMOST_READY_S = 60;

function metresBetween(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

const rideS = (from, to) => (metresBetween(from, to) * ROAD_FACTOR) / METRES_PER_S;

function toMs(value) {
  if (value === null || value === undefined) return null;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function cookingS(trip, now) {
  if (trip.status === 'READY') return 0;
  const prep = trip.prep_minutes * 60;
  const acceptedAt = toMs(trip.accepted_at);
  if (acceptedAt === null) return prep;
  return Math.max(ALMOST_READY_S, prep - (now - acceptedAt) / 1000);
}

/**
 * Seconds until the food arrives, or null once delivered/cancelled.
 * `rider` is the assigned rider's latest {lat, lng}, or null when unknown.
 */
function secondsLeft(trip, rider = null, now = Date.now()) {
  if (trip.status === 'DELIVERED' || trip.status === 'CANCELLED') return null;
  const pickup = trip.pickup;
  const drop = trip.drop;
  if (trip.status === 'PICKED_UP') {
    return rideS(rider || pickup, drop) + HANDOVER_S;
  }
  const toPickup = rider ? rideS(rider, pickup) : FIND_RIDER_S + REACH_RESTAURANT_S;
  return cookingS(trip, now) + toPickup + rideS(pickup, drop) + HANDOVER_S;
}

module.exports = {
  FIND_RIDER_S,
  REACH_RESTAURANT_S,
  HANDOVER_S,
  ALMOST_READY_S,
  metresBetween,
  rideS,
  secondsLeft,
};
