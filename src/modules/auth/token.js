const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { getConfig } = require('../../config/env');
const AppError = require('../../utils/AppError');
const { id } = require('../../utils/validation');

const roleSchema = z.enum(['customer', 'restaurant', 'rider', 'admin']);
const claimsSchema = z.object({ sub: id, role: roleSchema });

function signToken(user) {
  return jwt.sign({ role: user.role }, getConfig().jwtSecret, {
    subject: user.id,
    algorithm: 'HS256',
    expiresIn: '24h',
  });
}

function verifyToken(token) {
  try {
    // Pin the algorithm; never trust the alg header in the token.
    const payload = jwt.verify(token, getConfig().jwtSecret, {
      algorithms: ['HS256'],
    });
    const claims = claimsSchema.parse(payload);
    return { id: claims.sub, role: claims.role };
  } catch {
    throw new AppError('The token is not valid or has expired', 401, 'UNAUTHENTICATED');
  }
}

module.exports = { signToken, verifyToken };
