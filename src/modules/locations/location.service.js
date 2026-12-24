const { pool } = require('../../config/db');

const ONLINE_MS = 60_000;
const EARTH_RADIUS_M = 6_371_000;

function metresBetween(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/** Resolve a rider's profile UUID from their login user id. */
async function resolveRiderId(userId, db = pool) {
  const { rows } = await db.query(
    `SELECT id FROM riders
      WHERE id = $1 OR user_id = $1
      ORDER BY (id = $1) DESC
      LIMIT 1`,
    [userId]
  );
  return rows[0]?.id ?? null;
}

/** Save a rider's latest ping in PostgreSQL. Dispatching reads only this table. */
async function savePing(userId, lat, lng) {
  const { rows } = await pool.query(
    `UPDATE riders
        SET current_latitude = $2,
            current_longitude = $3,
            last_location_at = clock_timestamp(),
            status = CASE WHEN status = 'offline' THEN 'available' ELSE status END
      WHERE id = $1 OR user_id = $1
      RETURNING id`,
    [userId, lat, lng]
  );
  return rows[0]?.id ?? null;
}

function positionFromRow(row, key = 'id') {
  if (!row || row.current_latitude === null || row.current_longitude === null || !row.last_location_at) {
    return null;
  }
  const position = {
    lat: Number(row.current_latitude),
    lng: Number(row.current_longitude),
    at: row.last_location_at instanceof Date ? row.last_location_at.getTime() : Date.parse(row.last_location_at),
  };
  return key ? { riderId: row[key], ...position } : position;
}

/** Latest known position for one rider, or null if they have never pinged. */
async function riderPosition(riderId) {
  const { rows } = await pool.query(
    `SELECT id, current_latitude, current_longitude, last_location_at
       FROM riders
      WHERE id = $1 OR user_id = $1
      ORDER BY (id = $1) DESC
      LIMIT 1`,
    [riderId]
  );
  const p = positionFromRow(rows[0], null);
  return p ? { lat: p.lat, lng: p.lng, at: p.at } : null;
}

/** Latest positions for several riders, keyed by profile id. Never throws. */
async function positionsFor(riderIds) {
  const ids = [...new Set(riderIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const { rows } = await pool.query(
    `SELECT id, current_latitude, current_longitude, last_location_at
       FROM riders
      WHERE id = ANY($1::uuid[])`,
    [ids]
  );
  const map = new Map();
  for (const row of rows) {
    const p = positionFromRow(row, null);
    if (p) map.set(row.id, { lat: p.lat, lng: p.lng, at: p.at });
  }
  return map;
}

/**
 * Riders verified, pinged within the last 60 seconds and within `radiusKm`
 * of a point, nearest first. Straight-line haversine distance in metres.
 */
async function nearby(lat, lng, radiusKm) {
  const { rows } = await pool.query(
    `SELECT id, current_latitude, current_longitude
       FROM riders
      WHERE is_verified
        AND current_latitude IS NOT NULL
        AND current_longitude IS NOT NULL
        AND last_location_at > clock_timestamp() - ($1::float * interval '1 millisecond')`,
    [ONLINE_MS]
  );
  const origin = { lat, lng };
  const radiusM = radiusKm * 1000;
  return rows
    .map((row) => {
      const p = { lat: Number(row.current_latitude), lng: Number(row.current_longitude) };
      return { id: row.id, distance: Math.round(metresBetween(origin, p)) };
    })
    .filter((rider) => rider.distance <= radiusM)
    .sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1));
}

/** For ops: the 100 riders heard from most recently. */
async function listRiders() {
  const { rows } = await pool.query(
    `SELECT r.id, u.full_name AS name, r.capacity, r.slots_used, r.last_location_at
       FROM riders r
       JOIN users u ON u.id = r.user_id
      WHERE r.last_location_at IS NOT NULL
      ORDER BY r.last_location_at DESC, r.id
      LIMIT 100`
  );
  return rows.map((row) => {
    const at = row.last_location_at instanceof Date ? row.last_location_at : new Date(row.last_location_at);
    return {
      id: row.id,
      name: row.name,
      capacity: Number(row.capacity),
      slots_used: Number(row.slots_used),
      online: Date.now() - at.getTime() < ONLINE_MS,
      last_seen: at.toISOString(),
    };
  });
}

module.exports = {
  ONLINE_MS,
  metresBetween,
  resolveRiderId,
  savePing,
  riderPosition,
  positionsFor,
  nearby,
  listRiders,
};
