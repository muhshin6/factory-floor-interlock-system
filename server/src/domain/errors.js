/**
 * Typed domain error carrying an HTTP-mappable status code and machine-readable error code.
 */
export class DomainError extends Error {
  /**
   * @param {string} code Machine-readable error identifier
   * @param {string} message Human-readable error explanation
   * @param {number} [statusCode=400] Suggested HTTP status code
   * @param {object} [details={}] Extra context for debugging/auditing
   */
  constructor(code, message, statusCode = 400, details = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

