'use strict';

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = {
  AppError,
  badRequest: (message = 'Bad request', details) => new AppError(400, 'bad_request', message, details),
  unauthorized: (message = 'Unauthorized') => new AppError(401, 'unauthorized', message),
  forbidden: (message = 'Forbidden') => new AppError(403, 'forbidden', message),
  notFound: (message = 'Not found') => new AppError(404, 'not_found', message),
  conflict: (message = 'Conflict', details) => new AppError(409, 'conflict', message, details),
  insufficientFunds: (message = 'Not enough V-Bucks') => new AppError(402, 'insufficient_funds', message),
};
