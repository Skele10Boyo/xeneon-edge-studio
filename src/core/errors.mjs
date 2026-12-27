/**
 * Error for bad user input (missing fields, wrong file type, unknown action).
 * The API server answers these with a 4xx status instead of a 500.
 */
export class InputError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'InputError';
    this.statusCode = statusCode;
    this.code = 'BAD_INPUT';
  }
}
