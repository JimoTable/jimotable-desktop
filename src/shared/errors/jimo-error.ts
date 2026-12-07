export const JIMO_ERROR_CODES = [
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'INVALID_IDENTIFIER',
  'INVALID_SCHEMA',
  'INVALID_QUERY',
  'INVALID_PAYLOAD',
  'VERSION_CONFLICT',
  'UNIQUE_VIOLATION',
  'RELATION_RESTRICTED',
  'UNAUTHORIZED_LAN',
  'FORBIDDEN',
  'CONFLICT',
  'IMPORT_INVALID',
  'STORAGE_ERROR',
  'INTERNAL_ERROR'
] as const

export type JimoErrorCode = (typeof JIMO_ERROR_CODES)[number]

export interface JimoErrorPayload {
  code: JimoErrorCode
  message: string
  details?: Record<string, unknown>
}

const HTTP_STATUS_BY_CODE: Record<JimoErrorCode, number> = {
  NOT_FOUND: 404,
  ALREADY_EXISTS: 409,
  INVALID_IDENTIFIER: 400,
  INVALID_SCHEMA: 400,
  INVALID_QUERY: 400,
  INVALID_PAYLOAD: 400,
  VERSION_CONFLICT: 409,
  UNIQUE_VIOLATION: 409,
  RELATION_RESTRICTED: 409,
  UNAUTHORIZED_LAN: 401,
  FORBIDDEN: 403,
  CONFLICT: 409,
  IMPORT_INVALID: 422,
  STORAGE_ERROR: 500,
  INTERNAL_ERROR: 500
}

export class JimoError extends Error {
  readonly code: JimoErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: JimoErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'JimoError'
    this.code = code
    this.details = details
  }

  get httpStatus(): number {
    return HTTP_STATUS_BY_CODE[this.code]
  }

  toPayload(): JimoErrorPayload {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {})
    }
  }
}

export function isJimoError(error: unknown): error is JimoError {
  return error instanceof JimoError
}
