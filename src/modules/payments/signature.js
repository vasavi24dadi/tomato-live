const { createHmac, timingSafeEqual } = require('node:crypto');
const AppError = require('../../utils/AppError');

// X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>

const MAX_AGE_S = 5 * 60;

function hmac(secret, t, rawBody) {
  return createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
}

/** Build a provider-style signature header. Useful for tests and the mock payer. */
function sign(secret, rawBody, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${hmac(secret, String(t), rawBody).toString('hex')}`;
}

/** 401 unless the provider signed exactly these bytes within the last 5 minutes. */
function verifySignature(secret, header, rawBody) {
  const parts = new Map(
    (header ?? '')
      .split(',')
      .map((part) => part.trim().split('=', 2))
  );
  const t = parts.get('t') ?? '';
  const v1 = parts.get('v1') ?? '';
  if (!/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/i.test(v1)) {
    throw new AppError(
      'Send X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>',
      401,
      'INVALID_SIGNATURE'
    );
  }
  const expected = hmac(secret, t, rawBody);
  const received = Buffer.from(v1, 'hex');
  // Constant-time comparison: never reveal how much of a guess matched.
  if (received.length !== expected.length || !timingSafeEqual(expected, received)) {
    throw new AppError('The signature does not match the body', 401, 'INVALID_SIGNATURE');
  }
  if (Math.abs(Date.now() / 1000 - Number(t)) > MAX_AGE_S) {
    throw new AppError(
      'The signature timestamp is more than 5 minutes off',
      401,
      'SIGNATURE_EXPIRED'
    );
  }
}

module.exports = { sign, verifySignature, MAX_AGE_S };
