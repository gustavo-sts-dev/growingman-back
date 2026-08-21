import type { FastifyRequest } from 'fastify';

/**
 * Parser de `application/json` que trata corpo VAZIO como `{}`.
 *
 * O parser padrão do Fastify recusa `Content-Type: application/json` sem corpo
 * (FST_ERR_CTP_EMPTY_JSON_BODY). Foi o que quebrou o DELETE que desconecta o
 * Mercado Pago: o cliente anunciava JSON, não mandava nada, e a rota — que nem
 * lê o corpo — respondia erro.
 *
 * Corrigir só no cliente deixa a armadilha de pé para o próximo que chamar a
 * API (app, curl, outro frontend) e ainda entrega uma fonte barata de erro para
 * quem estiver sondando o servidor.
 *
 * Isso NÃO afrouxa validação: rota que precisa de corpo tem `schema.body`, e
 * passa a falhar com "campo obrigatório" — mensagem útil para quem integra — em
 * vez de um erro de parser que não explica nada.
 */
export function jsonBodyParser(
  _req: FastifyRequest,
  body: string | Buffer,
  done: (err: Error | null, value?: unknown) => void,
): void {
  const texto = body.toString().trim();

  if (texto === '') {
    done(null, {});
    return;
  }

  try {
    done(null, JSON.parse(texto));
  } catch {
    // JSON de fato malformado continua sendo erro DO CLIENTE: 400, não 500.
    const erro = Object.assign(new Error('Corpo JSON inválido.'), {
      statusCode: 400,
      code: 'FST_ERR_CTP_INVALID_JSON_BODY',
    });
    done(erro);
  }
}
