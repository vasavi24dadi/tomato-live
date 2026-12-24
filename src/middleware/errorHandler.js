const AppError = require('../utils/AppError');
const logger = require('../utils/logger');

function isKnownClientError(err) {
  if (err && err.code === '22021') {
    return new AppError('Text contains a character we cannot store', 400, 'INVALID_TEXT');
  }
  if (err && err.code === '23505') {
    return new AppError('A record with this value already exists', 409, 'CONFLICT');
  }
  if (err && typeOf(err) === 'entity.too.large') {
    return new AppError('The body is too large', 413, 'BODY_TOO_LARGE');
  }
  return undefined;
}

function typeOf(err) {
  return err && err.type;
}

// Express recognizes error-handling middleware by its four parameters.
function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  const isInvalidJson = err && err.type === 'entity.parse.failed';

  let normalized;
  if (isInvalidJson) {
    normalized = new AppError('Invalid JSON payload', 400);
  } else if (err instanceof AppError) {
    normalized = err;
  } else {
    normalized = isKnownClientError(err);
  }

  if (!normalized) {
    const status = Number.isInteger(err?.statusCode ?? err?.status)
      ? err.statusCode ?? err.status
      : 500;
    if (status >= 400 && status < 500) {
      normalized = new AppError('The request could not be read', status, 'BAD_REQUEST');
    } else {
      logger.error('Unhandled request error', {
        method: req.method,
        path: req.path,
        error: err?.message || 'Unknown error',
      });
      normalized = new AppError('Internal server error', 500);
    }
  }

  const statusCode = normalized.statusCode;
  const error = { status: statusCode, message: normalized.message };
  if (normalized.code) error.code = normalized.code;
  if (Array.isArray(normalized.details) && normalized.details.length > 0) {
    error.details = normalized.details;
  }

  if (statusCode === 401) res.set('WWW-Authenticate', 'Bearer');

  return res.status(statusCode).json({ error });
}

module.exports = errorHandler;
