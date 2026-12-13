/** Writes a chunk of text as is (no newline added), like `process.stdout.write`. */
export type TextWriter = (text: string) => void;

/** The two streams a command writes to. Tests pass in-memory writers. */
export interface CliStreams {
  readonly out: TextWriter;
  readonly err: TextWriter;
}

export const PROCESS_STREAMS: CliStreams = {
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
};

/**
 * Terminal output for commands. Results go to stdout, so they can be piped; warnings and notices
 * go to stderr, next to the logs. Commands inject this instead of using `console` or `process`, so
 * tests can read what they print.
 */
export class CliOutput {
  constructor(private readonly streams: CliStreams) {}

  /** Prints one line of the command's result to stdout. */
  line(text = ''): void {
    this.streams.out(`${text}\n`);
  }

  /** Writes raw text to stdout without adding a newline (e.g. CSV or JSON export). */
  write(text: string): void {
    this.streams.out(text);
  }

  /** Prints one line of diagnostics (a warning, a notice) to stderr. */
  warn(text: string): void {
    this.streams.err(`${text}\n`);
  }
}
