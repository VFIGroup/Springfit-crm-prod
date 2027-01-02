/**
 * Loads and validates environment variables once, at startup.
 * If anything required is missing or malformed the app refuses to start,
 * so misconfiguration is caught at deploy time instead of at 3am.
 *
 * Everywhere else in the app should import `config` from here and never
 * read `process.env` directly.
 */
import { homedir } from 'node:os';
import path from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { AI_MODEL_KEYS } from '#constants/ai.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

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

/** An optional setting where an empty value (`KEY=` in .env) means "not set". */
const optional = (schema) => z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/**
 * "123456789=springfit, 987654321=serta" -> Map { '123456789' => 'springfit', … }.
 * Used to file Meta pages and forms (and Google Ads lead forms) under a brand.
 */
const idBrandMap = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const map = new Map();
    for (const pair of (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      // Dashes allowed, as Google Ads shows account ids: 458-972-3823=springfit.
      const [rawId, brand] = pair.split('=').map((part) => part.trim());
      const id = rawId?.replaceAll('-', '');
      if (!/^\d{1,32}$/.test(id ?? '') || !LEAD_BRAND_KEYS.includes(brand)) {
        ctx.addIssue({
          code: 'custom',
          message: `"${pair}" should look like 123456789=springfit (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
        });
        return z.NEVER;
      }
      map.set(id, brand);
    }
    return map;
  });

/**
 * "springfit.com=springfit, sertaindia.com=serta" -> Map { 'springfit.com' => 'springfit', … }.
 * Website domains whose enquiry forms may send leads, and the brand each one belongs to.
 * "www." is matched automatically.
 */
const hostBrandMap = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const map = new Map();
    for (const pair of (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const [rawHost, brand] = pair.split('=').map((part) => part.trim().toLowerCase());
      const host = rawHost
        ?.replace(/^https?:\/\//, '')
        .replace(/^www\./, '')
        .replace(/\/.*$/, '');
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host ?? '') || !LEAD_BRAND_KEYS.includes(brand)) {
        ctx.addIssue({
          code: 'custom',
          message: `"${pair}" should look like springfit.com=springfit (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
        });
        return z.NEVER;
      }
      map.set(host, brand);
    }
    return map;
  });

/**
 * "amore=<key>, springfit=<key>" -> Map { '<key>' => 'amore', … }.
 * MyOperator accounts: each account's webhook sends its own key, which says the brand.
 */
const keyBrandMap = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const map = new Map();
    for (const pair of (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const [brand, key] = pair.split('=').map((part) => part.trim());
      if (!LEAD_BRAND_KEYS.includes(brand) || !/^[A-Za-z0-9_-]{32,128}$/.test(key ?? '')) {
        ctx.addIssue({
          code: 'custom',
          message: `Each entry should look like amore=<random key of 32+ letters/digits> (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
        });
        return z.NEVER;
      }
      map.set(key, brand);
    }
    return map;
  });

/**
 * "springfit=<companyId>|<api key>|<secret key>|<public IVR id>, serta=…" -> Map { brand => [account] }.
 * MyOperator click to call (OBD API), one entry per MyOperator account. A brand may have several
 * accounts; a call goes through the account its caller belongs to. See docs/calls.md.
 */
const callAccountsMap = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const map = new Map();
    for (const pair of (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const separator = pair.indexOf('=');
      const brand = pair.slice(0, separator).trim();
      const [companyId, apiKey, secret, publicIvrId] = pair
        .slice(separator + 1)
        .split('|')
        .map((part) => part.trim());
      const valid = (text) => /^[A-Za-z0-9._-]{4,256}$/.test(text ?? '');
      if (
        separator < 1 ||
        !LEAD_BRAND_KEYS.includes(brand) ||
        ![companyId, apiKey, secret, publicIvrId].every(valid)
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `Each entry should look like springfit=<company id>|<Calling API key>|<secret key>|<public IVR id> (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
        });
        return z.NEVER;
      }
      if (!map.has(brand)) map.set(brand, []);
      map.get(brand).push({ companyId, apiKey, secret, publicIvrId });
    }
    return map;
  });

/**
 * "durfi=<incoming agent id>|<Bolna number>|<outgoing agent id>, …" -> Map { brand => agent }.
 * The Bolna AI agents, one entry per brand (docs/ai-calls.md). The outgoing agent may be left out,
 * and so may the number until it is bought ("durfi=<id>||<id>"): then neither can be switched on.
 */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const bolnaAgentsMap = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const map = new Map();
    const used = new Set(); // an agent belongs to one brand, or its calls would go to the wrong one
    for (const pair of (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const separator = pair.indexOf('=');
      const brand = pair.slice(0, separator).trim();
      const [incomingAgentId, number = '', outgoingAgentId = ''] = pair
        .slice(separator + 1)
        .split('|')
        .map((part) => part.trim().toLowerCase());
      const ids = [incomingAgentId, outgoingAgentId].filter(Boolean);
      const valid =
        separator > 0 &&
        LEAD_BRAND_KEYS.includes(brand) &&
        !map.has(brand) &&
        UUID.test(incomingAgentId) &&
        ids.every((id) => UUID.test(id) && !used.has(id)) &&
        incomingAgentId !== outgoingAgentId &&
        (!number || /^\+[1-9]\d{7,14}$/.test(number));
      if (!valid) {
        ctx.addIssue({
          code: 'custom',
          message: `Each entry should look like durfi=<incoming agent id>|+91XXXXXXXXXX|<outgoing agent id>, once per brand, every agent id used once (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
        });
        return z.NEVER;
      }
      for (const id of ids) used.add(id);
      map.set(brand, { incomingAgentId, number: number || null, outgoingAgentId: outgoingAgentId || null });
    }
    return map;
  });

/**
 * "springfit=<token>, springfit=<token>, serta=<token>" -> Map { 'springfit' => [two tokens], … }.
 * MyOperator Calling API tokens (one per account) for fetching call recordings. A brand may have
 * several accounts; each recording is asked for with that brand's tokens in turn.
 */
const brandTokensMap = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const map = new Map();
    for (const pair of (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const separator = pair.indexOf('=');
      const brand = pair.slice(0, separator).trim();
      const token = pair.slice(separator + 1).trim();
      if (separator < 1 || !LEAD_BRAND_KEYS.includes(brand) || !/^[A-Za-z0-9._-]{16,256}$/.test(token)) {
        ctx.addIssue({
          code: 'custom',
          message: `Each entry should look like springfit=<Calling API token> (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
        });
        return z.NEVER;
      }
      map.set(brand, [...(map.get(brand) ?? []), token]);
    }
    return map;
  });

/**
 * "durfi=<token>, serta=<token>" -> Map { brand => token }. WhatsApp System User tokens for brands
 * whose WhatsApp account is in another business portfolio (each portfolio has its own system
 * user). Error messages never include the token.
 */
const brandValueMap = (what) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      const map = new Map();
      for (const pair of (value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)) {
        const separator = pair.indexOf('=');
        const brand = pair.slice(0, separator).trim();
        const secret = pair.slice(separator + 1).trim();
        if (separator < 1 || !LEAD_BRAND_KEYS.includes(brand) || !/^[A-Za-z0-9._-]{16,1024}$/.test(secret)) {
          ctx.addIssue({
            code: 'custom',
            message: `Each entry should look like durfi=<${what}> (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
          });
          return z.NEVER;
        }
        map.set(brand, secret);
      }
      return map;
    });

const whatsappTokensMap = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const map = new Map();
    for (const pair of (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const separator = pair.indexOf('=');
      const brand = pair.slice(0, separator).trim();
      const token = pair.slice(separator + 1).trim();
      if (separator < 1 || !LEAD_BRAND_KEYS.includes(brand) || !/^[A-Za-z0-9._-]{16,1024}$/.test(token)) {
        ctx.addIssue({
          code: 'custom',
          message: `Each entry should look like durfi=<token> (brands: ${LEAD_BRAND_KEYS.join(', ')})`,
        });
        return z.NEVER;
      }
      map.set(brand, token);
    }
    return map;
  });

const splitList = (value) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]{0,98}\.myshopify\.com$/;

/**
 * "springfit-x.myshopify.com=<value>, durfi-x.myshopify.com=<value>" -> Map { domain => value }.
 * For the Shopify store settings: brand, app client id and client secret per store. Error
 * messages name the store only, never the value (the value may be a secret).
 */
const shopMap = (what, valid, example) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      const map = new Map();
      for (const pair of (value ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)) {
        const separator = pair.indexOf('=');
        const domain = pair.slice(0, separator).trim().toLowerCase();
        const item = pair.slice(separator + 1).trim();
        if (separator < 1 || !SHOP_DOMAIN.test(domain)) {
          ctx.addIssue({
            code: 'custom',
            message: `Each entry should start with the store's .myshopify.com address, like ${example}`,
          });
          return z.NEVER;
        }
        if (!valid(item)) {
          ctx.addIssue({ code: 'custom', message: `The ${what} for ${domain} doesn't look right` });
          return z.NEVER;
        }
        map.set(domain, item);
      }
      return map;
    });

/** Comma-separated stores ("a.myshopify.com, b.myshopify.com") -> Set. */
const shopList = z
  .string()
  .optional()
  .transform((value, ctx) => {
    const domains = splitList((value ?? '').toLowerCase());
    const wrong = domains.find((domain) => !SHOP_DOMAIN.test(domain));
    if (wrong) {
      ctx.addIssue({ code: 'custom', message: `"${wrong}" should look like my-store.myshopify.com` });
      return z.NEVER;
    }
    return new Set(domains);
  });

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
    // The "set your password" link in a new person's welcome email.
    ACCOUNT_SETUP_TTL_HOURS: z.coerce.number().int().positive().max(168).default(72),

    // Encrypts lead phone numbers and emails at rest. 32+ random bytes, base64-encoded.
    // Losing it makes stored contact details unreadable: keep it in your secrets manager.
    LEAD_DATA_KEY: z
      .string({ error: 'LEAD_DATA_KEY is required' })
      .refine(
        (value) => Buffer.from(value, 'base64').length >= 32,
        'LEAD_DATA_KEY must be at least 32 random bytes, base64-encoded',
      ),
    // Phone numbers without a country code are read as this country (ISO 3166 code).
    DEFAULT_PHONE_COUNTRY: z
      .string()
      .regex(/^[A-Z]{2}$/, 'DEFAULT_PHONE_COUNTRY must be a 2-letter country code like IN')
      .default('IN'),
    // How many phone numbers one person may reveal per day (roles with lead.phone.reveal).
    PHONE_REVEAL_DAILY_LIMIT: z.coerce.number().int().positive().default(200),
    // Most rows a single lead export may contain.
    LEAD_EXPORT_MAX_ROWS: z.coerce.number().int().positive().max(100_000).default(10_000),

    // Frontend base URL, used to build links in emails (reset password).
    CLIENT_URL: z.url().default('http://localhost:5180'),
    // Comma-separated list of origins allowed to call the API. Defaults to CLIENT_URL.
    CORS_ORIGINS: z.string().optional(),

    COOKIE_SAME_SITE: z.enum(['strict', 'lax', 'none']).default('strict'),
    COOKIE_DOMAIN: z.string().optional(),

    EMAIL_FROM: z.string().default('VFI CRM <no-reply@vfigroup.org>'),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: booleanString,
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),

    // Where uploaded files (visit photos) are kept: 'disk' (UPLOAD_DIR) or 's3' (a private bucket).
    FILE_STORAGE: z.enum(['disk', 's3']).default('disk'),
    // Folder for FILE_STORAGE=disk. Default: backend/uploads (git-ignored).
    UPLOAD_DIR: z.string().optional(),
    // For FILE_STORAGE=s3. Access comes from the server's IAM role, so no keys go here.
    S3_BUCKET: optional(z.string()),
    AWS_REGION: z.string().default('ap-south-1'),

    // ---- Automatic backups (docs/backups.md). Off while BACKUP_S3_BUCKET is empty. ----
    // A private bucket used for nothing else. Access comes from the server's IAM role.
    BACKUP_S3_BUCKET: optional(z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)),
    BACKUP_S3_REGION: optional(z.string()),
    // Public half of the recovery key ("age1…"). The private half never goes on this server.
    BACKUP_RECOVERY_KEY: optional(z.string().regex(/^age1[0-9a-z]{50,}$/, 'should start with age1')),
    // File with the restore-test key: opens database backups only, never the settings backup.
    BACKUP_TEST_KEY_FILE: optional(z.string()),
    // How many of each to keep. The bucket's own rules delete old ones (deploy/aws/backup-bucket.yaml).
    BACKUP_KEEP_DAILY: z.coerce.number().int().min(3).max(365).default(14),
    BACKUP_KEEP_WEEKLY: z.coerce.number().int().min(0).max(104).default(8),
    BACKUP_KEEP_MONTHLY: z.coerce.number().int().min(0).max(120).default(12),
    // The newest few also stay on this server, for a quick restore.
    BACKUP_KEEP_LOCAL: z.coerce.number().int().min(0).max(30).default(3),
    BACKUP_DIR: optional(z.string()),
    // Folder with mongodump and mongorestore, and the mongod used for restore tests (default: PATH).
    BACKUP_TOOLS_DIR: optional(z.string()),
    BACKUP_MONGOD: z.string().default('mongod'),
    // Files and folders in the settings backup, comma separated (default: see backup.settings.js).
    BACKUP_CONFIG_PATHS: optional(z.string()),
    // Optional: an outside "did it run?" service opens an alarm when this address stays quiet.
    BACKUP_PING_URL: optional(z.url({ protocol: /^https$/ })),

    // ---- Meta lead ads (Facebook / Instagram). See README "Lead sources: Meta lead ads". ----
    // App secret: checks that webhook calls really come from Meta.
    META_APP_SECRET: optional(z.string()),
    // Any long random string; typed into the Meta app dashboard when adding the webhook.
    META_VERIFY_TOKEN: optional(z.string().min(16, 'META_VERIFY_TOKEN must be at least 16 characters long')),
    // System User (or long-lived) token with leads_retrieval: reads each lead's answers.
    META_ACCESS_TOKEN: optional(z.string()),
    META_GRAPH_VERSION: z
      .string()
      .regex(/^v\d+\.\d+$/, 'META_GRAPH_VERSION must look like v26.0')
      .default('v26.0'),
    // Which brand each Facebook page's leads belong to, and per-form exceptions.
    META_PAGE_BRANDS: idBrandMap,
    META_FORM_BRANDS: idBrandMap,

    // ---- WhatsApp (Cloud API, straight from Meta). See docs/whatsapp.md. ----
    // Uses the same Meta app as lead ads: webhook calls are signed with META_APP_SECRET.
    // Any long random string; typed into the app's WhatsApp webhook settings.
    WHATSAPP_VERIFY_TOKEN: optional(
      z.string().min(16, 'WHATSAPP_VERIFY_TOKEN must be at least 16 characters long'),
    ),
    // System User token with whatsapp_business_messaging and whatsapp_business_management.
    WHATSAPP_ACCESS_TOKEN: optional(z.string()),
    // Brands whose WhatsApp account is in another business portfolio: brand=<that portfolio's
    // System User token>, comma-separated. Other brands use WHATSAPP_ACCESS_TOKEN.
    WHATSAPP_BRAND_TOKENS: whatsappTokensMap,
    // Brands whose WhatsApp runs on their own portfolio's Meta app (Meta only delivers messages to
    // an app in the same portfolio): brand=<that app's App secret>. Checks its webhook signatures
    // and signs its token's calls. Other brands use the main app (META_APP_SECRET).
    WHATSAPP_BRAND_APP_SECRETS: brandValueMap('App secret'),
    // Which brand each WhatsApp number belongs to: <phone number id>=<brand>, comma-separated.
    // The phone number id is shown in WhatsApp Manager / the app's API setup (not the number itself).
    WHATSAPP_NUMBER_BRANDS: idBrandMap,
    // The WhatsApp Business Accounts the numbers are in, comma-separated (each brand's message
    // templates are read from the account its number is in).
    WHATSAPP_WABA_ID: z
      .string()
      .optional()
      .transform((value, ctx) => {
        const ids = (value ?? '')
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean);
        const wrong = ids.find((id) => !/^\d{1,32}$/.test(id));
        if (wrong) {
          ctx.addIssue({ code: 'custom', message: `"${wrong}" is not a WhatsApp Business Account id` });
          return z.NEVER;
        }
        return [...new Set(ids)];
      }),

    // ---- WhatsApp sending profiles (see docs/whatsapp.md → "Sending profiles"). All optional:
    // left out, every brand keeps today's sending ("legacy"). They are read as plain text and
    // checked per brand (whatsapp/sending-profile.js), so a mistake in one brand's entries stops
    // only that brand's sending, never the CRM or incoming messages.
    // brand=disabled|legacy|independent
    WHATSAPP_SENDING_MODES: optional(z.string().max(2000)),
    // brand=<phone number id>: the number a brand writes from (needed when it has several).
    WHATSAPP_OUTBOUND_NUMBERS: optional(z.string().max(2000)),
    // brand=<Messaging account id>: sent as messaging_account_id (independent mode only).
    WHATSAPP_MESSAGING_ACCOUNTS: optional(z.string().max(2000)),
    // brand=<account id>: the only account a brand's templates are read from.
    WHATSAPP_TEMPLATE_ACCOUNTS: optional(z.string().max(2000)),
    // <WhatsApp or Messaging account id>=brand: accounts allowed to deliver a brand's webhooks.
    WHATSAPP_ACCOUNT_BRANDS: optional(z.string().max(4000)),
    // brand=brand|main: whose token signs a brand's sends (independent mode needs it to be clear).
    WHATSAPP_CREDENTIAL_SOURCES: optional(z.string().max(2000)),
    // brand=<Meta app id>: for the Developer page and the profile fingerprint only.
    WHATSAPP_APP_IDS: optional(z.string().max(2000)),
    // Phone number ids the CRM must never send from (and never map to a brand).
    WHATSAPP_DENIED_NUMBER_IDS: optional(z.string().max(2000)),
    // Your own INR rate per message to India, when it isn't Meta's: "marketing=<₹>,utility=<₹>",
    // optionally with "from=YYYY-MM-DD". Normally empty: Meta's dated rate card is used, and a rate
    // set in Campaigns → Rates and limits comes before both. docs/whatsapp-pricing.md.
    WHATSAPP_TEMPLATE_RATES: optional(z.string().max(300)),
    // Extra operations that also get messaging_account_id: reaction, read. Off by default: Meta's
    // documentation names only message sends.
    WHATSAPP_ACCOUNT_ID_OPERATIONS: optional(z.string().max(200)),
    // Brands whose standby copies (chats another app owns) are kept and become leads, comma-
    // separated (e.g. "durfi"). Empty: none; such copies only make the chat read-only.
    WHATSAPP_STANDBY_LEADS: optional(z.string().max(200)),
    // ---- WhatsApp campaigns (broadcasts; docs/whatsapp-campaigns.md) ----
    // off (default): campaigns can be drafted and approved, never sent. dry_run: everything runs
    // except the call to Meta (nothing is sent or charged). live: sends for real.
    WHATSAPP_CAMPAIGNS_MODE: z.enum(['off', 'dry_run', 'live']).default('off'),
    // ---- WhatsApp automations (order updates, lead follow-ups…; docs/whatsapp-automations.md) ----
    // off (default): automations can be built and approved, nothing is enrolled or sent. dry_run:
    // triggers enrol people and every step runs except the call to Meta. live: sends for real
    // (each brand and trigger still has its own switch, off until someone turns it on).
    WHATSAPP_AUTOMATIONS_MODE: z.enum(['off', 'dry_run', 'live']).default('off'),
    // ---- Importing old chats from ConvertWay (docs/whatsapp-history.md) ----
    // Rows stored per second (0: as fast as possible). Atlas Free allows 100 operations a second for
    // everything together; raise this after an upgrade.
    WHATSAPP_HISTORY_ROWS_PER_SECOND: z.coerce.number().int().min(0).max(10_000).default(50),
    // Imports stop before the database gets bigger than this (MB). A full database stops the CRM.
    WHATSAPP_HISTORY_MAX_DB_MB: z.coerce.number().int().min(1).max(1_000_000).default(400),

    // ---- AI assistant for WhatsApp (WhatsApp → AI assistant). Each provider is optional; the
    // models of a provider without a key can't be chosen. Keys never go in the database.
    ANTHROPIC_API_KEY: optional(z.string().min(20, 'ANTHROPIC_API_KEY looks too short')),
    OPENAI_API_KEY: optional(z.string().min(20, 'OPENAI_API_KEY looks too short')),
    // The models that can be chosen, comma-separated (constants/ai.js keys). The rest are off.
    AI_MODELS_ENABLED: z
      .string()
      .default('claude-haiku-5-5')
      .transform((value, ctx) => {
        const keys = value
          .split(',')
          .map((key) => key.trim())
          .filter(Boolean);
        const unknown = keys.find((key) => !AI_MODEL_KEYS.includes(key));
        if (unknown || keys.length === 0) {
          ctx.addIssue({
            code: 'custom',
            message: `AI_MODELS_ENABLED: "${unknown ?? ''}" is not a known model (${AI_MODEL_KEYS.join(', ')})`,
          });
          return z.NEVER;
        }
        return [...new Set(keys)];
      }),

    // ---- Website enquiry forms (lead capture script on the brand websites). ----
    // Which website sends leads for which brand. Empty: website leads are off.
    WEBSITE_ORIGIN_BRANDS: hostBrandMap,

    // ---- MyOperator calls (IVR). See README "Lead sources: phone calls (MyOperator)". ----
    // brand=key for each MyOperator account; the key is sent in the webhook's x-crm-key header.
    MYOPERATOR_WEBHOOK_KEYS: keyBrandMap,
    // brand=<Calling API token> for each MyOperator account, to play call recordings in the CRM.
    // Empty: calls still arrive, but recordings can't be played.
    MYOPERATOR_API_TOKENS: brandTokensMap,
    // brand=<company id>|<Calling API key>|<secret key>|<public IVR id>: calling customers from the CRM.
    MYOPERATOR_CALL_ACCOUNTS: callAccountsMap,
    MYOPERATOR_OBD_URL: z.url().default('https://obd-api.myoperator.co/obd-api-v1'),

    // ---- Bolna AI calls (docs/ai-calls.md). Only on the server: the Mac shares its database. ----
    BOLNA_API_KEY: optional(z.string().min(10)),
    // Our own secret, sent back by Bolna in the x-crm-key header of its webhook.
    BOLNA_WEBHOOK_KEY: optional(z.string().min(24, 'BOLNA_WEBHOOK_KEY must be at least 24 characters')),
    BOLNA_AGENTS: bolnaAgentsMap,
    // Calls the AI places itself: off, dry_run (only lists who it would call) or live. Calls it
    // answers are always recorded, whatever this says.
    BOLNA_MODE: z.enum(['off', 'dry_run', 'live']).default('off'),
    BOLNA_API_URL: z.url().default('https://api.bolna.ai'),

    // ---- Meta: pages connected through Facebook Login (Developer → Integrations). ----
    // For pages the System User can't be given (owned by a portfolio we can't access): someone
    // with access to the page signs in with Facebook, and the CRM keeps that page's token.
    // The VFI CRM app's id (developers.facebook.com → App settings → Basic). Turns the feature on.
    META_APP_ID: optional(z.string().regex(/^\d{1,32}$/, 'META_APP_ID must be the numeric app id')),
    // "Facebook Login for Business" apps: the configuration id. When set it is used instead of
    // META_LOGIN_SCOPES (the permissions are chosen in that configuration).
    META_LOGIN_CONFIG_ID: optional(z.string().regex(/^\d{1,32}$/, 'META_LOGIN_CONFIG_ID must be numeric')),
    // Classic Facebook Login: the permissions asked for, comma-separated.
    META_LOGIN_SCOPES: z
      .string()
      .default(
        'pages_show_list,pages_read_engagement,pages_manage_metadata,pages_manage_ads,leads_retrieval',
      ),
    // Where Facebook sends the admin back to. Must be listed in the app's "Valid OAuth Redirect
    // URIs". Default: <CLIENT_URL>/admin/integrations/meta/callback
    META_LOGIN_REDIRECT_URL: optional(z.url()),

    // ---- Google Ads lead forms. See README "Lead sources: Google Ads lead forms". ----
    // The "Key" pasted into each lead form's webhook settings; Google sends it with every lead.
    GOOGLE_WEBHOOK_KEY: optional(
      z.string().min(32, 'GOOGLE_WEBHOOK_KEY must be at least 32 characters long (use a random value)'),
    ),
    // Optional: lead forms whose leads always belong to a brand (webhook and API).
    GOOGLE_FORM_BRANDS: idBrandMap,

    // ---- Google Ads API: reads lead form submissions itself, no per-form setup. ----
    // OAuth client ("Desktop app") of the Google Cloud project that has Google Ads API access.
    GOOGLE_ADS_CLIENT_ID: optional(z.string()),
    GOOGLE_ADS_CLIENT_SECRET: optional(z.string()),
    // The Google Ads accounts to read leads from (10-digit ids, dashes allowed), comma-separated.
    GOOGLE_ADS_CUSTOMER_IDS: z
      .string()
      .optional()
      .transform((value, ctx) => {
        const ids = (value ?? '')
          .split(',')
          .map((id) => id.trim().replaceAll('-', ''))
          .filter(Boolean);
        const wrong = ids.find((id) => !/^\d{10}$/.test(id));
        if (wrong) {
          ctx.addIssue({ code: 'custom', message: `"${wrong}" is not a 10-digit Google Ads account id` });
          return z.NEVER;
        }
        return [...new Set(ids)];
      }),
    // Only if access to the accounts comes through a manager account: that manager's id.
    GOOGLE_ADS_LOGIN_CUSTOMER_ID: optional(
      z
        .string()
        .transform((value) => value.replaceAll('-', '').trim())
        .pipe(z.string().regex(/^\d{10}$/, 'GOOGLE_ADS_LOGIN_CUSTOMER_ID must be a 10-digit account id')),
    ),
    // No longer required by Google (access comes from the Cloud project); sent only if set.
    GOOGLE_ADS_DEVELOPER_TOKEN: optional(z.string()),
    GOOGLE_ADS_API_VERSION: z
      .string()
      .regex(/^v\d+$/, 'GOOGLE_ADS_API_VERSION must look like v26')
      .default('v26'),
    GOOGLE_ADS_POLL_MINUTES: z.coerce.number().int().min(2).max(120).default(10),
    // Brand rules when a campaign or form name doesn't say the brand: campaign id=brand,
    // and a default brand per account (account id=brand).
    GOOGLE_CAMPAIGN_BRANDS: idBrandMap,
    GOOGLE_ACCOUNT_BRANDS: idBrandMap,

    // Shopify stores (one private Dev Dashboard app per store): store -> brand, client id and
    // client secret. See docs/account-management.md, "Shopify orders".
    SHOPIFY_STORES: shopMap(
      'brand',
      (brand) => LEAD_BRAND_KEYS.includes(brand),
      'my-store.myshopify.com=springfit',
    ),
    SHOPIFY_CLIENT_IDS: shopMap(
      'client id',
      (id) => /^[A-Za-z0-9]{16,64}$/.test(id),
      'my-store.myshopify.com=<client id>',
    ),
    SHOPIFY_CLIENT_SECRETS: shopMap(
      'client secret',
      (secret) => /^[A-Za-z0-9_-]{16,256}$/.test(secret),
      'my-store.myshopify.com=<client secret>',
    ),
    SHOPIFY_API_VERSION: z
      .string()
      .regex(/^\d{4}-\d{2}$/, 'SHOPIFY_API_VERSION must look like 2026-10')
      .default('2026-10'),
    SHOPIFY_SYNC_MINUTES: z.coerce.number().int().min(15).max(1440).default(180),
    // Where Shopify sends webhooks. Defaults to CLIENT_URL + /api/v1/webhooks/shopify.
    SHOPIFY_WEBHOOK_URL: optional(z.url()),
    // ---- Shopping reminders (docs/whatsapp-automations.md → "Shopping reminders"). Both empty: off. ----
    // Stores whose checkouts the CRM receives (comma-separated, each also in SHOPIFY_STORES). The
    // catch-up then adds the checkouts/create and checkouts/update webhooks to those stores.
    SHOPIFY_CHECKOUT_STORES: shopList,
    // Stores the CRM asks which orders were delivered (the same form), for the “Order delivered”
    // automation. Empty: off. Needs no new permission; Shopify must know about the deliveries.
    SHOPIFY_DELIVERY_STORES: shopList,
    // brand=key for each website with the shopping pixel. The key is in the page's code, so it is
    // not a secret: it only says which brand an event belongs to.
    STOREFRONT_TRACKING_KEYS: keyBrandMap,
    // Tests only: send Shopify API calls to a local fake (http://127.0.0.1:1234) instead of the store.
    SHOPIFY_API_ORIGIN: optional(z.url()),
  })
  .superRefine((env, ctx) => {
    // The webhook needs both: one without the other is a half-finished setup.
    if (Boolean(env.META_APP_SECRET) !== Boolean(env.META_VERIFY_TOKEN)) {
      const missing = env.META_APP_SECRET ? 'META_VERIFY_TOKEN' : 'META_APP_SECRET';
      ctx.addIssue({
        code: 'custom',
        path: [missing],
        message: `${missing} is required when the other Meta webhook setting is set`,
      });
    }

    if (Boolean(env.GOOGLE_ADS_CLIENT_ID) !== Boolean(env.GOOGLE_ADS_CLIENT_SECRET)) {
      const missing = env.GOOGLE_ADS_CLIENT_ID ? 'GOOGLE_ADS_CLIENT_SECRET' : 'GOOGLE_ADS_CLIENT_ID';
      ctx.addIssue({
        code: 'custom',
        path: [missing],
        message: `${missing} is required when the other Google Ads OAuth setting is set`,
      });
    }

    for (const domain of env.SHOPIFY_STORES.keys()) {
      for (const [key, label] of [
        ['SHOPIFY_CLIENT_IDS', 'client id'],
        ['SHOPIFY_CLIENT_SECRETS', 'client secret'],
      ]) {
        if (!env[key].has(domain)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${domain} is in SHOPIFY_STORES but has no ${label}`,
          });
        }
      }
    }
    for (const key of ['SHOPIFY_CLIENT_IDS', 'SHOPIFY_CLIENT_SECRETS']) {
      for (const domain of env[key].keys()) {
        if (!env.SHOPIFY_STORES.has(domain)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${domain} is not in SHOPIFY_STORES (add its brand there)`,
          });
        }
      }
    }
    for (const key of ['SHOPIFY_CHECKOUT_STORES', 'SHOPIFY_DELIVERY_STORES']) {
      for (const domain of env[key]) {
        if (!env.SHOPIFY_STORES.has(domain)) {
          ctx.addIssue({ code: 'custom', path: [key], message: `${domain} is not in SHOPIFY_STORES` });
        }
      }
    }
    if (env.SHOPIFY_API_ORIGIN && env.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['SHOPIFY_API_ORIGIN'],
        message: 'SHOPIFY_API_ORIGIN is for tests only',
      });
    }

    // WhatsApp: the webhook is checked with the Meta app secret, and a token needs numbers to use.
    if ((env.WHATSAPP_VERIFY_TOKEN || env.WHATSAPP_ACCESS_TOKEN) && !env.META_APP_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['META_APP_SECRET'],
        message: 'META_APP_SECRET is required for WhatsApp (webhook calls are signed with it)',
      });
    }
    if (env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_NUMBER_BRANDS.size === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['WHATSAPP_NUMBER_BRANDS'],
        message: 'WHATSAPP_NUMBER_BRANDS is required with WHATSAPP_ACCESS_TOKEN (<phone number id>=<brand>)',
      });
    }

    if (env.FILE_STORAGE === 's3' && !env.S3_BUCKET) {
      ctx.addIssue({
        code: 'custom',
        path: ['S3_BUCKET'],
        message: 'S3_BUCKET is required when FILE_STORAGE=s3',
      });
    }

    if (env.BACKUP_S3_BUCKET) {
      for (const key of ['BACKUP_RECOVERY_KEY', 'BACKUP_TEST_KEY_FILE']) {
        if (!env[key])
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} is required with BACKUP_S3_BUCKET (npm run backup-keys)`,
          });
      }
      if (env.BACKUP_S3_BUCKET === env.S3_BUCKET)
        ctx.addIssue({
          code: 'custom',
          path: ['BACKUP_S3_BUCKET'],
          message: 'Backups need their own bucket, not the uploads one',
        });
    }

    // SMTP is optional, even in production: accounts are managed by admins, so email only carries
    // account emails (welcome, forgot password, password changed). Without it they're skipped.
    if (env.NODE_ENV !== 'production') return;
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
    accountSetupTtlMs: env.ACCOUNT_SETUP_TTL_HOURS * 60 * 60 * 1000,
  },

  leads: {
    dataKey: Buffer.from(env.LEAD_DATA_KEY, 'base64'),
    defaultPhoneCountry: env.DEFAULT_PHONE_COUNTRY,
    phoneRevealDailyLimit: env.PHONE_REVEAL_DAILY_LIMIT,
    exportMaxRows: env.LEAD_EXPORT_MAX_ROWS,
  },

  cookie: {
    sameSite: env.COOKIE_SAME_SITE,
    domain: env.COOKIE_DOMAIN,
    secure: env.NODE_ENV === 'production' || env.COOKIE_SAME_SITE === 'none',
  },

  google: {
    // Webhook calls are accepted once the key is set.
    webhookEnabled: Boolean(env.GOOGLE_WEBHOOK_KEY),
    webhookKey: env.GOOGLE_WEBHOOK_KEY,
    formBrands: env.GOOGLE_FORM_BRANDS,
    campaignBrands: env.GOOGLE_CAMPAIGN_BRANDS,
    accountBrands: env.GOOGLE_ACCOUNT_BRANDS,
    ads: {
      // The reader runs once the OAuth client and accounts are set and someone has connected
      // (npm run google -- connect).
      configured: Boolean(env.GOOGLE_ADS_CLIENT_ID && env.GOOGLE_ADS_CUSTOMER_IDS.length > 0),
      clientId: env.GOOGLE_ADS_CLIENT_ID,
      clientSecret: env.GOOGLE_ADS_CLIENT_SECRET,
      customerIds: env.GOOGLE_ADS_CUSTOMER_IDS,
      loginCustomerId: env.GOOGLE_ADS_LOGIN_CUSTOMER_ID,
      developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN,
      apiVersion: env.GOOGLE_ADS_API_VERSION,
      pollIntervalMs: env.GOOGLE_ADS_POLL_MINUTES * 60 * 1000,
    },
  },

  meta: {
    // Webhook calls are accepted (and queued) once these two are set...
    webhookEnabled: Boolean(env.META_APP_SECRET && env.META_VERIFY_TOKEN),
    appSecret: env.META_APP_SECRET,
    verifyToken: env.META_VERIFY_TOKEN,
    // ...and turned into CRM leads once there is a token to read them with.
    accessToken: env.META_ACCESS_TOKEN,
    graphVersion: env.META_GRAPH_VERSION,
    pageBrands: env.META_PAGE_BRANDS,
    formBrands: env.META_FORM_BRANDS,
    login: {
      // Facebook Login needs the app id and secret (the secret swaps the sign-in code for a token).
      enabled: Boolean(env.META_APP_ID && env.META_APP_SECRET),
      appId: env.META_APP_ID,
      configId: env.META_LOGIN_CONFIG_ID,
      scopes: splitList(env.META_LOGIN_SCOPES),
      redirectUrl:
        env.META_LOGIN_REDIRECT_URL ??
        `${env.CLIENT_URL.replace(/\/$/, '')}/admin/integrations/meta/callback`,
    },
  },

  shopify: {
    enabled: env.SHOPIFY_STORES.size > 0,
    stores: [...env.SHOPIFY_STORES].map(([domain, brand]) => ({
      domain,
      brand,
      clientId: env.SHOPIFY_CLIENT_IDS.get(domain),
      clientSecret: env.SHOPIFY_CLIENT_SECRETS.get(domain),
    })),
    apiVersion: env.SHOPIFY_API_VERSION,
    syncIntervalMs: env.SHOPIFY_SYNC_MINUTES * 60 * 1000,
    webhookUrl: env.SHOPIFY_WEBHOOK_URL ?? `${env.CLIENT_URL.replace(/\/$/, '')}/api/v1/webhooks/shopify`,
    apiOrigin: env.SHOPIFY_API_ORIGIN ?? null,
    checkoutStores: env.SHOPIFY_CHECKOUT_STORES,
    deliveryStores: env.SHOPIFY_DELIVERY_STORES,
  },

  storefront: {
    trackingKeys: env.STOREFRONT_TRACKING_KEYS,
    trackingUrl: `${env.CLIENT_URL.replace(/\/$/, '')}/api/v1/webhooks/storefront`,
  },

  website: {
    enabled: env.WEBSITE_ORIGIN_BRANDS.size > 0,
    originBrands: env.WEBSITE_ORIGIN_BRANDS,
  },

  whatsapp: {
    // Webhook calls are accepted (and queued) once these two are set...
    webhookEnabled: Boolean(env.META_APP_SECRET && env.WHATSAPP_VERIFY_TOKEN),
    verifyToken: env.WHATSAPP_VERIFY_TOKEN,
    // ...and chats can be read and answered once there is a token and at least one number.
    enabled: Boolean(env.META_APP_SECRET && env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_NUMBER_BRANDS.size > 0),
    accessToken: env.WHATSAPP_ACCESS_TOKEN,
    numberBrands: env.WHATSAPP_NUMBER_BRANDS,
    brandTokens: env.WHATSAPP_BRAND_TOKENS,
    brandAppSecrets: env.WHATSAPP_BRAND_APP_SECRETS,
    wabaIds: env.WHATSAPP_WABA_ID,
    // Raw text, parsed by whatsapp/sending-profile.js.
    sending: {
      modes: env.WHATSAPP_SENDING_MODES ?? '',
      outboundNumbers: env.WHATSAPP_OUTBOUND_NUMBERS ?? '',
      messagingAccounts: env.WHATSAPP_MESSAGING_ACCOUNTS ?? '',
      templateAccounts: env.WHATSAPP_TEMPLATE_ACCOUNTS ?? '',
      accountBrands: env.WHATSAPP_ACCOUNT_BRANDS ?? '',
      credentialSources: env.WHATSAPP_CREDENTIAL_SOURCES ?? '',
      appIds: env.WHATSAPP_APP_IDS ?? '',
      deniedNumberIds: env.WHATSAPP_DENIED_NUMBER_IDS ?? '',
      accountIdOperations: env.WHATSAPP_ACCOUNT_ID_OPERATIONS ?? '',
      standbyLeads: env.WHATSAPP_STANDBY_LEADS ?? '',
    },
    templateRates: env.WHATSAPP_TEMPLATE_RATES ?? '',
    campaigns: {
      mode: env.WHATSAPP_CAMPAIGNS_MODE,
    },
    automations: {
      mode: env.WHATSAPP_AUTOMATIONS_MODE,
    },
    history: {
      rowsPerSecond: env.WHATSAPP_HISTORY_ROWS_PER_SECOND,
      maxDatabaseMb: env.WHATSAPP_HISTORY_MAX_DB_MB,
    },
  },

  ai: {
    anthropicKey: env.ANTHROPIC_API_KEY,
    openaiKey: env.OPENAI_API_KEY,
    enabledModels: env.AI_MODELS_ENABLED,
  },

  myOperator: {
    enabled: env.MYOPERATOR_WEBHOOK_KEYS.size > 0,
    keyBrands: env.MYOPERATOR_WEBHOOK_KEYS,
    apiTokens: env.MYOPERATOR_API_TOKENS,
    callAccounts: env.MYOPERATOR_CALL_ACCOUNTS,
    obdUrl: env.MYOPERATOR_OBD_URL,
  },

  bolna: {
    configured: Boolean(env.BOLNA_API_KEY),
    apiKey: env.BOLNA_API_KEY ?? null,
    webhookKey: env.BOLNA_WEBHOOK_KEY ?? null,
    agents: env.BOLNA_AGENTS,
    mode: env.BOLNA_MODE,
    apiUrl: env.BOLNA_API_URL.replace(/\/+$/, ''),
  },

  uploads: {
    driver: env.FILE_STORAGE,
    dir: env.UPLOAD_DIR
      ? path.resolve(env.UPLOAD_DIR)
      : fileURLToPath(new URL('../../uploads', import.meta.url)),
    s3: { bucket: env.S3_BUCKET ?? null, region: env.AWS_REGION },
  },

  backup: {
    enabled: Boolean(env.BACKUP_S3_BUCKET),
    bucket: env.BACKUP_S3_BUCKET ?? null,
    region: env.BACKUP_S3_REGION ?? env.AWS_REGION,
    recoveryKey: env.BACKUP_RECOVERY_KEY ?? null,
    testKeyFile: env.BACKUP_TEST_KEY_FILE ?? null,
    keep: {
      daily: env.BACKUP_KEEP_DAILY,
      weekly: env.BACKUP_KEEP_WEEKLY,
      monthly: env.BACKUP_KEEP_MONTHLY,
      local: env.BACKUP_KEEP_LOCAL,
    },
    dir: path.resolve(env.BACKUP_DIR ?? path.join(homedir(), 'backups', 'auto')),
    toolsDir: env.BACKUP_TOOLS_DIR ?? null,
    mongod: env.BACKUP_MONGOD,
    configPaths:
      env.BACKUP_CONFIG_PATHS?.split(',')
        .map((item) => item.trim())
        .filter(Boolean) ?? null,
    pingUrl: env.BACKUP_PING_URL ?? null,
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
