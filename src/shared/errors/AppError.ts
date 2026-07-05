/**
 * Erro de aplicação tipado para respostas HTTP semânticas.
 *
 * Uso: lançar em qualquer camada (controller, service, repository) quando uma
 * regra de negócio ou pré-condição é violada. O `errorHandler` global captura
 * e devolve a resposta formatada ao cliente.
 *
 * @param message   Mensagem legível para o consumidor da API.
 * @param statusCode  HTTP status code (default 400).
 * @param code      Código de erro machine-readable opcional (ex: 'CONFLICT', 'NOT_FOUND').
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode = 400, code?: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code ?? this.deriveCode(statusCode);

    // Garante stack trace correto (aponta para o chamador, não para o construtor).
    Error.captureStackTrace(this, this.constructor);
  }

  /** Deriva um código semântico a partir do status HTTP quando não fornecido. */
  private deriveCode(status: number): string {
    switch (status) {
      case 400: return 'BAD_REQUEST';
      case 401: return 'UNAUTHORIZED';
      case 403: return 'FORBIDDEN';
      case 404: return 'NOT_FOUND';
      case 409: return 'CONFLICT';
      case 422: return 'UNPROCESSABLE_ENTITY';
      case 429: return 'TOO_MANY_REQUESTS';
      case 500: return 'INTERNAL_ERROR';
      case 501: return 'NOT_IMPLEMENTED';
      case 502: return 'BAD_GATEWAY';
      case 503: return 'SERVICE_UNAVAILABLE';
      default:  return 'ERROR';
    }
  }
}
