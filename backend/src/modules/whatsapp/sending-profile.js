/**
 * WhatsApp sending profiles: for each brand, how the CRM sends (see docs/whatsapp.md →
 * "Sending profiles").
 *
 * A brand's profile says:
 *   - mode: disabled (never sends), legacy (today's sending, unchanged) or independent (sends on
 *     an explicitly named Messaging account, with its own credentials);
 *   - the phone number it writes from, the Messaging account and template account it uses;
 *   - whose credentials sign its calls (the brand's own app, or the main app);
 *   - a fingerprint of all that, so a change to the profile makes the number "unverified" again.
 *
 * Built once from the configuration and never throws: a mistake in a brand's entries is a
 * "problem" on that brand only (its sending stops, everything else carries on), and incoming
 * messages are never affected. Secrets stay in this module: profiles carry only ids and labels.
 */
import { createHash } from 'node:crypto';
import { config } from '#config/env.js';
import { LEAD_BRAND_KEYS } from '#constants/leads.js';

export const SENDING_MODES = Object.freeze({
  DISABLED: 'disabled',
  LEGACY: 'legacy',
  INDEPENDENT: 'independent',
});
const MODE_KEYS = Object.values(SENDING_MODES);

/** Operations that put messaging_account_id in the request body (Meta documents message sends). */
const ACCOUNT_ID_OPERATIONS = Object.freeze(['text', 'media', 'template', 'interactive']);
/** Operations a server may add (WHATSAPP_ACCOUNT_ID_OPERATIONS): not covered by Meta's docs. */
const OPTIONAL_ACCOUNT_ID_OPERATIONS = Object.freeze(['reaction', 'read']);

const isId = (value) => /^\d{5,32}$/.test(String(value ?? ''));
const hash = (value) =>
  createHash('sha256')
    .update(String(value ?? ''))
    .digest('hex');

/**
 * "durfi=123, serta=456" -> [{ key, value }] plus the entries that don't parse. Keys and values
 * are trimmed; the raw text of a bad entry is never kept (it could hold a secret by mistake).
 */
function entries(text) {
  const good = [];
  const bad = [];
  for (const [index, pair] of String(text ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .entries()) {
    const separator = pair.indexOf('=');
    if (separator < 1) {
      // "durfi:independent": still the brand's mistake, so only that brand stops sending.
      const brand = LEAD_BRAND_KEYS.find((key) => pair.toLowerCase().startsWith(key));
      bad.push({ index, key: brand ?? null });
      continue;
    }
    good.push({ key: pair.slice(0, separator).trim(), value: pair.slice(separator + 1).trim(), index });
  }
  return { good, bad };
}

const list = (text) =>
  String(text ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Builds every brand's profile from the WhatsApp configuration (config.whatsapp, or a test's).
 * @returns {{ profiles: Map<string, object>, secrets: Map<string, object>, accountBrands: Map,
 *   conflictingAccounts: Set<string>, legacyAccounts: Set<string>, deniedNumbers: Set<string>,
 *   standbyLeads: Set<string>, problems: object[], warnings: object[] }}
 */
export function buildSendingProfiles(
  whatsapp = config.whatsapp,
  { mainAppSecret = config.meta.appSecret } = {},
) {
  const raw = whatsapp.sending ?? {};
  const problems = []; // global: about no single brand
  const warnings = [];
  const brandProblems = new Map(LEAD_BRAND_KEYS.map((brand) => [brand, []]));
  const brandWarnings = new Map(LEAD_BRAND_KEYS.map((brand) => [brand, []]));
  const problem = (brand, code, message) =>
    (brand ? brandProblems.get(brand) : problems).push({ code, message });
  const warning = (brand, code, message) =>
    (brand ? brandWarnings.get(brand) : warnings).push({ code, message });

  /** brand=value entries of one variable, with bad entries reported. */
  function brandValues(name, text, { validate, what }) {
    const map = new Map();
    const { good, bad } = entries(text);
    for (const item of bad) {
      problem(item.key, 'bad_entry', `${name}: entry ${item.index + 1} is not brand=value`);
      if (item.key) map.set(item.key, null);
    }
    for (const { key, value, index } of good) {
      if (!LEAD_BRAND_KEYS.includes(key)) {
        problem(null, 'unknown_brand', `${name}: entry ${index + 1} names an unknown brand`);
        continue;
      }
      if (!validate(value)) {
        problem(key, 'bad_value', `${name}: the ${what} for this brand is not valid`);
        map.set(key, null);
        continue;
      }
      if (map.has(key)) {
        problem(key, 'duplicate_entry', `${name}: this brand is listed twice`);
        map.set(key, null);
        continue;
      }
      map.set(key, value);
    }
    return map;
  }

  const modes = brandValues('WHATSAPP_SENDING_MODES', raw.modes, {
    validate: (value) => MODE_KEYS.includes(value),
    what: 'mode (disabled, legacy or independent)',
  });
  const outboundNumbers = brandValues('WHATSAPP_OUTBOUND_NUMBERS', raw.outboundNumbers, {
    validate: isId,
    what: 'phone number id',
  });
  const messagingAccounts = brandValues('WHATSAPP_MESSAGING_ACCOUNTS', raw.messagingAccounts, {
    validate: isId,
    what: 'Messaging account id',
  });
  const templateAccounts = brandValues('WHATSAPP_TEMPLATE_ACCOUNTS', raw.templateAccounts, {
    validate: isId,
    what: 'template account id',
  });
  const credentialSources = brandValues('WHATSAPP_CREDENTIAL_SOURCES', raw.credentialSources, {
    validate: (value) => value === 'brand' || value === 'main',
    what: 'credential source (brand or main)',
  });
  const appIds = brandValues('WHATSAPP_APP_IDS', raw.appIds, { validate: isId, what: 'app id' });

  // Numbers that must never be used to send.
  const deniedNumbers = new Set();
  for (const id of list(raw.deniedNumberIds)) {
    if (isId(id)) deniedNumbers.add(id);
    else problem(null, 'bad_entry', 'WHATSAPP_DENIED_NUMBER_IDS: an entry is not a phone number id');
  }

  const extraOperations = new Set();
  for (const operation of list(raw.accountIdOperations)) {
    if (OPTIONAL_ACCOUNT_ID_OPERATIONS.includes(operation)) extraOperations.add(operation);
    else
      warning(
        null,
        'unknown_operation',
        `WHATSAPP_ACCOUNT_ID_OPERATIONS: "${operation.slice(0, 20)}" is not one of ${OPTIONAL_ACCOUNT_ID_OPERATIONS.join(', ')}`,
      );
  }

  // Brands whose standby copies (chats another app owns) may be kept and become leads. Not part
  // of any profile's fingerprint: it changes what the CRM keeps, never how or whether it sends.
  const standbyLeads = new Set();
  for (const brand of list(raw.standbyLeads)) {
    if (LEAD_BRAND_KEYS.includes(brand)) standbyLeads.add(brand);
    else
      warning(
        null,
        'unknown_brand',
        `WHATSAPP_STANDBY_LEADS: "${brand.slice(0, 20)}" is not a brand, so it was left out`,
      );
  }

  // Accounts allowed to deliver each brand's webhooks: WHATSAPP_ACCOUNT_BRANDS plus each brand's
  // own Messaging and template accounts. One account for two brands is a conflict.
  const legacyAccounts = new Set((whatsapp.wabaIds ?? []).map(String));
  const accountBrands = new Map();
  const conflictingAccounts = new Set();
  const authorise = (accountId, brand) => {
    if (!accountId) return;
    const known = accountBrands.get(accountId);
    if (known && known !== brand) conflictingAccounts.add(accountId);
    else accountBrands.set(accountId, brand);
  };
  {
    const { good, bad } = entries(raw.accountBrands);
    for (const item of bad)
      problem(null, 'bad_entry', `WHATSAPP_ACCOUNT_BRANDS: entry ${item.index + 1} is not id=brand`);
    for (const { key, value, index } of good) {
      if (!isId(key) || !LEAD_BRAND_KEYS.includes(value)) {
        problem(null, 'bad_entry', `WHATSAPP_ACCOUNT_BRANDS: entry ${index + 1} is not <account id>=<brand>`);
        continue;
      }
      authorise(key, value);
    }
  }
  for (const [brand, id] of messagingAccounts) authorise(id, brand);
  for (const [brand, id] of templateAccounts) authorise(id, brand);
  for (const accountId of conflictingAccounts) {
    problem(null, 'account_conflict', `Account ${accountId} is given to more than one brand`);
  }

  // The numbers of each brand (WHATSAPP_NUMBER_BRANDS), without denied ones.
  const numbersOf = new Map(LEAD_BRAND_KEYS.map((brand) => [brand, []]));
  for (const [phoneNumberId, brand] of whatsapp.numberBrands ?? new Map()) {
    if (deniedNumbers.has(String(phoneNumberId))) {
      warning(brand, 'denied_number', `Number ${phoneNumberId} is denied: it is never used to send`);
      continue;
    }
    numbersOf.get(brand)?.push(String(phoneNumberId));
  }

  const brands = new Set(
    [...(whatsapp.numberBrands?.values() ?? [])].concat(
      [modes, outboundNumbers, messagingAccounts, templateAccounts, credentialSources, appIds].flatMap(
        (map) => [...map.keys()],
      ),
    ),
  );

  const profiles = new Map();
  const secrets = new Map();
  for (const brand of LEAD_BRAND_KEYS) {
    if (!brands.has(brand)) continue;
    const numbers = numbersOf.get(brand);
    const configuredMode = modes.get(brand);
    let mode = configuredMode ?? SENDING_MODES.LEGACY;
    if (modes.has(brand) && configuredMode === null) mode = SENDING_MODES.DISABLED; // bad value: stay safe
    const independent = mode === SENDING_MODES.INDEPENDENT;

    // The number it writes from: explicit, or the brand's only number. Never "the first one".
    let phoneNumberId = null;
    let numberSource = null;
    if (outboundNumbers.has(brand)) {
      const chosen = outboundNumbers.get(brand);
      if (!chosen) {
        // reported above
      } else if (deniedNumbers.has(chosen)) {
        problem(brand, 'outbound_number_denied', `The outbound number ${chosen} is on the denied list`);
      } else if (whatsapp.numberBrands?.get(chosen) !== brand) {
        problem(
          brand,
          'outbound_number_not_mapped',
          whatsapp.numberBrands?.has(chosen)
            ? `The outbound number ${chosen} belongs to another brand`
            : `The outbound number ${chosen} is not in WHATSAPP_NUMBER_BRANDS`,
        );
      } else {
        phoneNumberId = chosen;
        numberSource = 'configured';
      }
    } else if (independent) {
      problem(
        brand,
        'outbound_number_missing',
        'Independent mode needs WHATSAPP_OUTBOUND_NUMBERS for this brand',
      );
    } else if (numbers.length === 1) {
      phoneNumberId = numbers[0];
      numberSource = 'only_number';
    } else if (numbers.length > 1) {
      warning(
        brand,
        'outbound_number_ambiguous',
        'This brand has several numbers and no WHATSAPP_OUTBOUND_NUMBERS entry: replies go from each chat’s own number, new chats can’t be started',
      );
    }
    if (numbers.length === 0 && mode !== SENDING_MODES.DISABLED) {
      problem(brand, 'no_number', 'This brand has no number in WHATSAPP_NUMBER_BRANDS');
    }

    // Messaging account: independent mode only, and never one of the existing (legacy) accounts.
    const messagingAccountId = messagingAccounts.get(brand) ?? null;
    if (independent) {
      if (!messagingAccounts.has(brand)) {
        problem(
          brand,
          'messaging_account_missing',
          'Independent mode needs WHATSAPP_MESSAGING_ACCOUNTS for this brand',
        );
      } else if (messagingAccountId && legacyAccounts.has(messagingAccountId)) {
        problem(
          brand,
          'messaging_account_is_legacy',
          `Messaging account ${messagingAccountId} is one of the existing accounts in WHATSAPP_WABA_ID, so it is not independent`,
        );
      }
      if (messagingAccountId && conflictingAccounts.has(messagingAccountId)) {
        problem(
          brand,
          'messaging_account_conflict',
          `Messaging account ${messagingAccountId} is given to another brand too`,
        );
      }
    } else if (messagingAccountId && mode === SENDING_MODES.LEGACY) {
      // Most likely an independent brand whose mode was taken away: legacy sends carry no
      // messaging_account_id, so Meta could bill the partner's account. Fail closed.
      problem(
        brand,
        'legacy_with_messaging_account',
        'Legacy mode with a Messaging account set: legacy sends name no account, so Meta could bill another one (the partner’s). To stop sending use disabled; to go back to legacy on purpose remove the brand from WHATSAPP_MESSAGING_ACCOUNTS',
      );
    } else if (messagingAccountId) {
      warning(
        brand,
        'messaging_account_unused',
        'A Messaging account is set, but only independent mode uses it',
      );
    }

    // Template account: configured, else (independent) the Messaging account, else (legacy) the
    // old lookup over WHATSAPP_WABA_ID.
    let templateAccountId = templateAccounts.get(brand) ?? null;
    let templateSource = templateAccountId ? 'configured' : null;
    if (templateAccounts.has(brand) && templateAccountId === null) templateSource = 'invalid';
    if (!templateSource && independent && messagingAccountId) {
      templateAccountId = messagingAccountId;
      templateSource = 'messaging_account';
    }
    if (!templateSource && !independent) templateSource = 'discovery';
    if (independent && templateAccountId && legacyAccounts.has(templateAccountId)) {
      problem(
        brand,
        'template_account_is_legacy',
        `Template account ${templateAccountId} is one of the existing accounts in WHATSAPP_WABA_ID`,
      );
    }
    if (templateAccountId && conflictingAccounts.has(templateAccountId)) {
      problem(
        brand,
        'template_account_conflict',
        `Template account ${templateAccountId} is given to another brand too`,
      );
    }

    // Credentials: the brand's own (token and app secret together) or, said or plain, the main app's.
    const brandToken = whatsapp.brandTokens?.get(brand) ?? null;
    const brandSecret = whatsapp.brandAppSecrets?.get(brand) ?? null;
    let credentialSource = null;
    const configuredSource = credentialSources.get(brand);
    if (credentialSources.has(brand) && configuredSource === null) {
      // reported above
    } else if (configuredSource === 'brand') {
      if (brandToken && brandSecret) credentialSource = 'brand';
      else
        problem(
          brand,
          'brand_credentials_missing',
          'This brand needs both WHATSAPP_BRAND_TOKENS and WHATSAPP_BRAND_APP_SECRETS',
        );
    } else if (configuredSource === 'main') {
      if (whatsapp.accessToken && mainAppSecret) credentialSource = 'main';
      else
        problem(
          brand,
          'main_credentials_missing',
          'The main WHATSAPP_ACCESS_TOKEN or META_APP_SECRET is missing',
        );
      if (brandToken || brandSecret)
        warning(brand, 'brand_credentials_unused', 'Brand credentials are set but main is chosen');
    } else if (brandToken && brandSecret) {
      credentialSource = 'brand';
    } else if (brandToken || brandSecret) {
      problem(
        brand,
        'brand_credentials_incomplete',
        'Only one of WHATSAPP_BRAND_TOKENS and WHATSAPP_BRAND_APP_SECRETS is set for this brand',
      );
    } else if (independent) {
      problem(
        brand,
        'credential_source_unclear',
        'Independent mode needs the brand’s own credentials, or WHATSAPP_CREDENTIAL_SOURCES=<brand>=main',
      );
    } else if (whatsapp.accessToken && mainAppSecret) {
      credentialSource = 'main';
    } else {
      problem(
        brand,
        'main_credentials_missing',
        'The main WHATSAPP_ACCESS_TOKEN or META_APP_SECRET is missing',
      );
    }
    const token =
      credentialSource === 'brand' ? brandToken : credentialSource === 'main' ? whatsapp.accessToken : null;
    const appSecret =
      credentialSource === 'brand' ? brandSecret : credentialSource === 'main' ? mainAppSecret : null;

    const ownProblems = brandProblems.get(brand);
    const valid = mode === SENDING_MODES.DISABLED ? false : ownProblems.length === 0;
    const appId = appIds.get(brand) ?? null;
    const fingerprint = hash(
      JSON.stringify({
        brand,
        mode,
        phoneNumberId,
        messagingAccountId: independent ? messagingAccountId : null,
        templateAccountId,
        credentialSource,
        appId,
        // Rotating the token or secret also makes the number unverified; the hashes never leave.
        token: token ? hash(token) : null,
        appSecret: appSecret ? hash(appSecret) : null,
      }),
    ).slice(0, 24);

    profiles.set(
      brand,
      Object.freeze({
        brand,
        mode,
        modeSource: configuredMode ? 'configured' : modes.has(brand) ? 'invalid' : 'default',
        phoneNumberId,
        numberSource,
        // The numbers it may send from: its outbound number only in independent mode; in legacy
        // mode every number of the brand (replies go from the chat's own number, as before).
        sendingNumbers: Object.freeze(independent ? (phoneNumberId ? [phoneNumberId] : []) : [...numbers]),
        numbers: Object.freeze([...numbers]),
        messagingAccountId: independent ? messagingAccountId : null,
        configuredMessagingAccountId: messagingAccountId,
        templateAccountId,
        templateSource,
        credentialSource,
        appId,
        accountIdOperations: Object.freeze(independent ? [...ACCOUNT_ID_OPERATIONS, ...extraOperations] : []),
        valid,
        problems: Object.freeze([...ownProblems]),
        warnings: Object.freeze([...brandWarnings.get(brand)]),
        fingerprint,
      }),
    );
    if (token && appSecret) secrets.set(brand, Object.freeze({ token, appSecret }));
  }

  return {
    profiles,
    secrets,
    accountBrands,
    conflictingAccounts,
    legacyAccounts,
    deniedNumbers,
    standbyLeads,
    problems,
    warnings,
  };
}

// ---- The server's profiles (built once) ----

let built = null;
const current = () => (built ??= buildSendingProfiles());

/** For tests: build again from the configuration. */
export function resetSendingProfiles() {
  built = null;
}

/** Every brand's profile (no secrets). */
export const sendingProfiles = () => [...current().profiles.values()];

/** One brand's profile, or null when the brand has no WhatsApp at all. */
export const profileFor = (brand) => current().profiles.get(brand) ?? null;

/** Problems and warnings that belong to no single brand. */
export const globalIssues = () => ({ problems: current().problems, warnings: current().warnings });

/** Is this number denied (never to be used to send)? */
export const isDeniedNumber = (phoneNumberId) => current().deniedNumbers.has(String(phoneNumberId));

/**
 * May the CRM keep a brand's standby copies (another app's chats) and make leads of them?
 * Off unless WHATSAPP_STANDBY_LEADS names the brand: Meta's terms allow keeping a chat's
 * messages, but say nothing explicit about turning them into CRM leads.
 */
export const standbyLeadsAllowed = (brand) => Boolean(brand) && current().standbyLeads.has(brand);

/** The fingerprint a number's sending status is kept against (its brand's profile + the number). */
export function numberFingerprint(profile, phoneNumberId) {
  return hash(`${profile.fingerprint}:${phoneNumberId}`).slice(0, 24);
}

/**
 * The token and app secret that sign a brand's sends. Only the brand's own profile's: never
 * another brand's, and never a fallback when its profile has none.
 */
export function sendingCredentials(brand) {
  const profile = profileFor(brand);
  if (!profile?.valid) return null;
  return current().secrets.get(brand) ?? null;
}

/**
 * May a webhook from `accountId` be processed for a number of `brand`?
 *   authorised: the account is the brand's (WHATSAPP_ACCOUNT_BRANDS, or its Messaging/template account)
 *   legacy: one of the existing accounts in WHATSAPP_WABA_ID (no brand named)
 *   unknown / none: not configured, or no id in the webhook (processed, as before)
 *   mismatch: the account is another brand's (held, never processed for either brand)
 *   conflict: the account is given to several brands (held)
 */
export function checkWebhookAccount(accountId, brand) {
  const id = accountId ? String(accountId) : '';
  if (!id) return 'none';
  const { accountBrands, conflictingAccounts, legacyAccounts } = current();
  if (conflictingAccounts.has(id)) return 'conflict';
  const owner = accountBrands.get(id);
  if (owner) return owner === brand ? 'authorised' : 'mismatch';
  if (legacyAccounts.has(id)) return 'legacy';
  return 'unknown';
}
