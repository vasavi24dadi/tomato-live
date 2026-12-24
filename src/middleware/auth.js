const AppError = require('../utils/AppError');
const { verifyToken } = require('../modules/auth/token');
const { idParams, validate } = require('../utils/validation');

function requireAuth(req, _res, next) {
  const [scheme, token] = (req.get('authorization') || '').split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) {
    throw new AppError(
      'Send a token: "Authorization: Bearer <token>"',
      401,
      'UNAUTHENTICATED'
    );
  }
  req.user = verifyToken(token);
  next();
}

function currentUser(req) {
  if (!req.user) throw new AppError('Log in first', 401, 'UNAUTHENTICATED');
  return req.user;
}

function requireRole(...roles) {
  return (req, _res, next) => {
    if (!roles.includes(currentUser(req).role)) {
      throw new AppError(`Only for: ${roles.join(', ')}`, 403, 'FORBIDDEN');
    }
    next();
  };
}

function requireSelf(req, _res, next) {
  const { id } = validate(idParams, req.params);
  if (id !== currentUser(req).id) {
    throw new AppError('You can only do this for your own account', 403, 'FORBIDDEN');
  }
  next();
}

module.exports = { requireAuth, currentUser, requireRole, requireSelf };
