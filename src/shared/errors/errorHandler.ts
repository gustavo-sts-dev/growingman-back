import { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from './AppError';
import { ZodError } from 'zod';
import { Prisma } from '@prisma/client';

/**
 * Error handler global do Fastify.
 *
 * Ordem de precedência:
 * 1. AppError       → erro de negócio explícito (status + code + message)
 * 2. ZodError       → falha de validação de schema (400)
 * 3. Fastify validation → falha de validação do framework (400)
 * 4. Prisma errors  → erros conhecidos do ORM (duplicate, not found)
 * 5. Fallback       → erro inesperado (500, sem detalhes em produção)
 */
export function errorHandler(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  // ── 1. AppError (regra de negócio) ─────────────────────────────────
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send({
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
    });
  }

  // ── 2. ZodError (validação de schema) ──────────────────────────────
  if (error instanceof ZodError) {
    return reply.status(400).send({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Dados de entrada inválidos',
      issues: error.format(),
    });
  }

  // ── 3. Fastify built-in validation ─────────────────────────────────
  if (error.validation) {
    return reply.status(400).send({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: error.message,
    });
  }

  // ── 4. Prisma errors ──────────────────────────────────────────────
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // P2002: Unique constraint violation (duplicate entry)
    if (error.code === 'P2002') {
      const target = (error.meta?.target as string[])?.join(', ') ?? 'campo';
      return reply.status(409).send({
        statusCode: 409,
        code: 'CONFLICT',
        message: `Registro duplicado: ${target} já existe.`,
      });
    }

    // P2025: Record not found
    if (error.code === 'P2025') {
      return reply.status(404).send({
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Registro não encontrado.',
      });
    }
  }

  // ── 5. Erros do próprio Fastify que já trazem status de CLIENTE ────
  // O framework classifica e define `statusCode` para coisas como corpo vazio,
  // JSON malformado, payload grande demais e rate limit. Sem este bloco tudo
  // isso caía no fallback e virava 500: o cliente recebia "erro do servidor"
  // por um erro dele, e o monitoramento enchia de 500 falsos que escondem as
  // falhas reais. Também é superfície de abuso — qualquer um conseguia gerar
  // 500 à vontade só mandando requisição malformada.
  if (
    typeof error.statusCode === 'number' &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    request.log.warn(
      { code: error.code, statusCode: error.statusCode, url: request.url },
      'Client error',
    );
    return reply.status(error.statusCode).send({
      statusCode: error.statusCode,
      code: error.code ?? 'BAD_REQUEST',
      message: error.message,
    });
  }

  // ── 6. Fallback (erro inesperado) ─────────────────────────────────
  // Usa structured logging do Fastify (Pino) em vez de console.error
  request.log.error(error, 'Unhandled error');

  const isDev = process.env.NODE_ENV !== 'production';

  return reply.status(500).send({
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    message: isDev ? error.message : 'Erro interno do servidor',
    // Stack NUNCA vaza em produção.
    ...(isDev && { stack: error.stack }),
  });
}
