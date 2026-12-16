/**
 * "Chrome on Windows", "Safari on iPhone": a short name for the device behind a user-agent string,
 * for the activity log and the sessions list. Good enough to tell devices apart, not a full parser.
 */
const BROWSERS = [
  [/EdgA?\/|Edg\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/CriOS\//, 'Chrome'],
  [/FxiOS\/|Firefox\//, 'Firefox'],
  [/Chrome\/|Chromium\//, 'Chrome'],
  [/Version\/[\d.]+.*Safari\//, 'Safari'],
  [/curl\//i, 'curl'],
  [/PostmanRuntime/i, 'Postman'],
  [/node|undici|axios/i, 'Script'],
];

const SYSTEMS = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/CrOS/, 'ChromeOS'],
  [/Mac OS X|Macintosh/, 'Mac'],
  [/Linux/, 'Linux'],
];

const firstMatch = (list, text) => list.find(([pattern]) => pattern.test(text))?.[1] ?? null;

export function describeDevice(userAgent) {
  if (!userAgent) return '';
  const browser = firstMatch(BROWSERS, userAgent);
  const system = firstMatch(SYSTEMS, userAgent);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? 'Unknown device';
}
