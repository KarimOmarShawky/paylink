export class AppError extends Error {
  statusCode: number;
  isOperational: boolean;

  constructor(message: string, statusCode: number, isOperational = true) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    // Keep `instanceof AppError` working after transpilation.
    Object.setPrototypeOf(this, AppError.prototype);
  }
}
