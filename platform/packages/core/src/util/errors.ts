/**
 * Error raised for problems the user can fix (bad configuration, unreadable contract, unknown
 * generator...). The CLI prints its message without a stack trace and exits with code 2.
 */
export class PlatformError extends Error {
  override readonly name = 'PlatformError';

  constructor(
    message: string,
    /** Schema of the contract the problem is about, so that validation can point at it. */
    readonly schema?: string,
  ) {
    super(message);
  }
}

export function fail(message: string, about: { schema?: string } = {}): never {
  throw new PlatformError(message, about.schema);
}
