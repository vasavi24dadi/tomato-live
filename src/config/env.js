const crypto = require('node:crypto');
const path = require('node:path');
const { z } = require('zod');

require('dotenv').config({
  path: path.resolve(__dirname, '../../.env'),
  quiet: true,
});

const truthy = new Set(['true', '1', 'yes', 'on']);
const falsy = new Set(['false', '0', 'no', 'off']);

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (truthy.has(normalized)) return true;
  if (falsy.has(normalized)) return false;
  throw new Error('Invalid boolean environment value. Use true/false.');
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  JWT_SECRET: z.string().min(32).optional(),
  WEBHOOK_SECRET: z.string().min(16).optional(),
  ENABLE_EVAL_HOOKS: z.string().optional(),
  EVAL_HOOKS_ENABLED: z.string().optional(),
  OFFER_TTL_MS: z.coerce.number().int().min(100).max(600000).default(30000),
  SWEEP_INTERVAL_MS: z.coerce.number().int().min(50).max(60000).default(1000),
  CORS_ORIGIN: z.string().default('*'),
  GEMINI_API_KEY: z
    .string()
    .optional()
    .transform((value) => {
      const trimmed = (value ?? '').trim();
      return trimmed || undefined;
    }),
  GEMINI_MODELS: z
    .string()
    .default('gemini-3.5-flash-lite,gemini-3.1-flash-lite')
    .transform((value) => value.split(',').map((m) => m.trim()).filter(Boolean)),
  TRACKING_HEARTBEAT_MS: z.coerce.number().int().min(50).max(120000).default(15000),
  TRACKING_MAX_MS: z.coerce.number().int().min(100).max(1800000).default(270000),
  TRACKING_POLL_MS: z.coerce.number().int().min(25).max(10000).default(250),
  AI_TIMEOUT_MS: z.coerce.number().int().min(100).max(30000).default(8000),
});

/**
 * Validate and normalize the environment settings used by the API.
 * Values are never echoed in error messages; only invalid variable names are shown.
 * In test mode an ephemeral secret is generated when none is supplied so unit tests
 * can run without persisting secrets. Production/development require real values.
 */
function loadConfig(env = process.env) {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const names = [
      ...new Set(
        result.error.issues.map((issue) => issue.path.join('.') || 'env')
      ),
    ];
    throw new Error(`Invalid environment configuration: ${names.join(', ')}`);
  }

  const data = result.data;
  let jwtSecret = data.JWT_SECRET;
  let webhookSecret = data.WEBHOOK_SECRET;

  if (!jwtSecret) {
    if (data.NODE_ENV !== 'test') {
      throw new Error('Invalid environment configuration: JWT_SECRET (minimum 32 characters)');
    }
    jwtSecret = crypto.randomBytes(32).toString('hex');
  }
  if (!webhookSecret) {
    if (data.NODE_ENV !== 'test') {
      throw new Error('Invalid environment configuration: WEBHOOK_SECRET (minimum 16 characters)');
    }
    webhookSecret = crypto.randomBytes(24).toString('hex');
  }

  const evalFlag =
    data.ENABLE_EVAL_HOOKS !== undefined
      ? data.ENABLE_EVAL_HOOKS
      : data.EVAL_HOOKS_ENABLED;
  let evalHooks = false;
  let evalActorsEnabled = false;
  try {
    evalHooks = parseBoolean(evalFlag, false);
    evalActorsEnabled = parseBoolean(data.ENABLE_EVAL_HOOKS, false);
  } catch {
    throw new Error('Invalid environment configuration: ENABLE_EVAL_HOOKS');
  }

  const corsOrigin = data.CORS_ORIGIN.trim();
  const corsOrigins =
    corsOrigin === '*'
      ? '*'
      : corsOrigin
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean);

  return {
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    jwtSecret,
    webhookSecret,
    evalHooks,
    evalActorsEnabled,
    offerTtlMs: data.OFFER_TTL_MS,
    sweepIntervalMs: data.SWEEP_INTERVAL_MS,
    corsOrigin: corsOrigins,
    geminiApiKey: data.GEMINI_API_KEY,
    geminiModels: data.GEMINI_MODELS,
    trackingHeartbeatMs: data.TRACKING_HEARTBEAT_MS,
    trackingMaxMs: data.TRACKING_MAX_MS,
    trackingPollMs: data.TRACKING_POLL_MS,
    aiTimeoutMs: data.AI_TIMEOUT_MS,
  };
}

let cached;
function getConfig() {
  if (!cached) cached = loadConfig(process.env);
  return cached;
}
function resetConfigCache() {
  cached = undefined;
}

module.exports = { loadConfig, getConfig, resetConfigCache, parseBoolean };
