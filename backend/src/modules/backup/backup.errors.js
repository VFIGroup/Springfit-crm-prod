/** A backup problem with a code that is safe to store and show; the message goes to the journal only. */
export class BackupError extends Error {
  constructor(code, message, options) {
    super(message ?? code, options);
    this.name = 'BackupError';
    this.code = code;
  }
}

/** Takes connection strings out of a tool's output (mongodump repeats the address in errors). */
export const withoutSecrets = (text) =>
  String(text ?? '')
    .replace(/mongodb(\+srv)?:\/\/\S+/gi, '<database address>')
    .replace(/AGE-SECRET-KEY-\S+/gi, '<key>');
