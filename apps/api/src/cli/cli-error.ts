/**
 * An expected failure of a command (bad input, nothing to do): the CLI prints only its message,
 * without a stack trace, and exits with `exitCode`. Any other error also exits with `1`.
 */
export class CliError extends Error {
  override readonly name = 'CliError';

  constructor(
    message: string,
    readonly exitCode = 1,
  ) {
    super(message);
  }
}
