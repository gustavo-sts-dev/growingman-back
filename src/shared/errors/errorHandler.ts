import { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from './AppError';
import { ZodError } from 'zod';

export function errorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send({
      statusCode: error.statusCode,
      error: 'Bad Request',
      message: error.message,
    });
  }

  if (error instanceof ZodError) {
    return reply.status(400).send({
      statusCode: 400,
      error: 'Validation Error',
      message: 'Invalid input data',
      issues: error.format(),
    });
  }


  if (error.validation) {
    return reply.status(400).send({
      statusCode: 400,
      error: 'Validation Error',
      message: error.message,
    });
  }


  if ((error as any).code === 11000) {
    return reply.status(409).send({
      statusCode: 409,
      error: 'Conflict',
      message: 'Duplicate entry found.',
    });
  }

  console.error(error);


  const isDev = process.env.NODE_ENV === 'development';

  return reply.status(500).send({
    statusCode: 500,
    error: 'Internal Server Error',
    message: isDev ? error.message : 'Internal server error',
    stack: isDev ? error.stack : undefined
  });
}
