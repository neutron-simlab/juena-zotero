// What a service refuses, with the HTTP status the Python routes answered, so the panel's client
// can treat it the same way (its ApiError carries the status).

export class ServiceError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ServiceError";
    this.status = status;
  }
}

export const notFound = (message: string) => new ServiceError(404, message);
export const conflict = (message: string) => new ServiceError(409, message);
export const invalid = (message: string) => new ServiceError(422, message);
