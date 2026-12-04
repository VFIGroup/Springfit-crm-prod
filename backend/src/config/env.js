/**
 * Loads and validates environment variables once, at startup.
 * If anything required is missing or malformed the app refuses to start,
 * so misconfiguration is caught at deploy time instead of at 3am.
 *
 * Everywhere else in the app should import `config` from here and never
 * read `process.env` directly.
 */
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// Load backend/.env if it exists. Real environment variables always win,
// so production platforms (Docker, Render, AWS…) can inject their own values.
if (process.env.NODE_ENV !== 'test') {
  try {
    loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const booleanString = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    // Not 5000: macOS uses that port for AirPlay Receiver.
    PORT: z.coerce.number().int().positive().default(5050),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    // Number of reverse proxies / load balancers in front of the app (needed for correct client IPs).
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),

    MONGODB_URI: z.string({ error: 'MONGODB_URI is required' }).min(1, 'MONGODB_URI is required'),
    MONGODB_MAX_POOL_SIZE: z.coerce.number().int().positive().default(10),

    JWT_ACCESS_SECRET: z
      .string({ error: 'JWT_ACCESS_SECRET is required' })
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters long'),
    JWT_ACCESS_EXPIRES_IN: z
      .string()
      .regex(/^\d+[smhd]$/, 'JWT_ACCESS_EXPIRES_IN must look like 15m, 1h, 30s…')
      .default('15m'),
    // How long "Keep me signed in" lasts, and how long a normal (not remembered) session lasts.
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
    SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),

    BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),
    PASSWORD_RESET_TTL_MINUTES: z.coerce.number().int().positive().default(15),

    // Frontend base URL, used to build links in emails (reset password).
    CLIENT_URL: z.url().default('http://localhost:5180'),
    // Comma-separated list of origins allowed to call the API. Defaults to CLIENT_URL.
    CORS_ORIGINS: z.string().optional(),

    COOKIE_SAME_SITE: z.enum(['strict', 'lax', 'none']).default('strict'),
    COOKIE_DOMAIN: z.string().optional(),

    EMAIL_FROM: z.string().default('SpringFit CRM <no-reply@springfit.local>'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: booleanString,
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    if (!env.SMTP_HOST) {
      ctx.addIssue({ code: 'custom', path: ['SMTP_HOST'], message: 'SMTP_HOST is required in production' });
    }
    if (env.BCRYPT_SALT_ROUNDS < 10) {
      ctx.addIssue({
        code: 'custom',
        path: ['BCRYPT_SALT_ROUNDS'],
        message: 'BCRYPT_SALT_ROUNDS must be at least 10 in production',
      });
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const problems = parsed.error.issues.map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`);
  throw new Error(`Invalid environment configuration:\n${problems.join('\n')}`);
}

const env = parsed.data;

const splitList = (value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export const config = Object.freeze({
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  isDevelopment: env.NODE_ENV === 'development',
  isTest: env.NODE_ENV === 'test',

  port: env.PORT,
  logLevel: env.LOG_LEVEL,
  trustProxy: env.TRUST_PROXY,

  clientUrl: env.CLIENT_URL.replace(/\/$/, ''),
  corsOrigins: env.CORS_ORIGINS ? splitList(env.CORS_ORIGINS) : [env.CLIENT_URL.replace(/\/$/, '')],

  mongo: {
    uri: env.MONGODB_URI,
    maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
  },

  jwt: {
    accessSecret: env.JWT_ACCESS_SECRET,
    accessExpiresIn: env.JWT_ACCESS_EXPIRES_IN,
    issuer: 'springfit-crm-api',
  },

  auth: {
    refreshTokenTtlMs: env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    sessionTtlMs: env.SESSION_TTL_HOURS * 60 * 60 * 1000,
    bcryptSaltRounds: env.BCRYPT_SALT_ROUNDS,
    passwordResetTtlMs: env.PASSWORD_RESET_TTL_MINUTES * 60 * 1000,
  },

  cookie: {
    sameSite: env.COOKIE_SAME_SITE,
    domain: env.COOKIE_DOMAIN,
    secure: env.NODE_ENV === 'production' || env.COOKIE_SAME_SITE === 'none',
  },

  email: {
    from: env.EMAIL_FROM,
    smtp: {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  },
});
