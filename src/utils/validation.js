const { z } = require('zod');
const AppError = require('../utils/AppError');

// Any UUID PostgreSQL accepts. Malformed ids fail here as 400, not as a DB 500.
const id = z.guid();
const idParams = z.object({ id });

// Keep coordinates within the WGS84 range and the slightly narrower latitude
// range used by the dispatch/tracking contract.
const latitude = z.number().min(-85.05).max(85.05);
const longitude = z.number().min(-180).max(180);
const point = z.object({ lat: latitude, lng: longitude });

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const normalizePoint = (value) =>
  isObject(value)
    ? {
        lat: value.lat ?? value.latitude,
        lng: value.lng ?? value.lon ?? value.long ?? value.longitude,
      }
    : value;

function validate(schema, input) {
  const result = schema.safeParse(input);
  if (result.success) return result.data;

  const details = result.error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
  }));

  throw new AppError('Some of the input is not valid', 400, 'VALIDATION_ERROR', details);
}

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

module.exports = {
  z,
  id,
  idParams,
  latitude,
  longitude,
  point,
  email,
  isObject,
  normalizePoint,
  validate,
};
