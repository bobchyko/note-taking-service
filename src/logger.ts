/**
 * Creates the application logger, and decides what must never reach the logs: bearer tokens, and
 * the note text, password hashes or emails that database errors would otherwise carry.
 */
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { pino, type DestinationStream, type Logger } from 'pino';
import { getPgError } from './db/errors.js';

/**
 * Turns an error into its loggable form.
 *
 * Drizzle puts every bound parameter into the error message, and Postgres puts conflicting values
 * into `detail`. Both are user data, so for a failed query only the SQL text (placeholders, no
 * values), the Postgres code and the stack frames are kept.
 */
export function serializeError(error: unknown): unknown {
  if (error instanceof DrizzleQueryError) {
    const pgError = getPgError(error);
    const frames = error.stack?.split('\n').filter((line) => /^\s+at /.test(line));
    return {
      type: 'DrizzleQueryError',
      message: 'Database query failed',
      query: error.query,
      // For a Postgres error the message describes the kind of failure. For anything else, such as
      // a refused connection, it holds the reason.
      cause: pgError
        ? { code: pgError.code, message: pgError.message, constraint: pgError.constraint }
        : { message: error.cause?.message },
      stack: frames?.join('\n'),
    };
  }
  return error instanceof Error ? pino.stdSerializers.err(error) : error;
}

/** Builds the logger. `destination` is for tests that need to read the output. */
export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino(
    {
      level,
      redact: ['req.headers.authorization', 'req.headers.cookie'],
      serializers: { err: serializeError },
      hooks: {
        // When an error is logged without a message, pino uses the error's own message, which would
        // bring back the query values that serializeError removes. Supply a message instead.
        logMethod(args, method) {
          const [entry, message] = args as unknown[];
          const hasError =
            entry instanceof Error ||
            (typeof entry === 'object' && entry !== null && 'err' in entry);
          if (hasError && message === undefined) method.apply(this, [entry, 'Error']);
          else method.apply(this, args);
        },
      },
    },
    destination,
  );
}
