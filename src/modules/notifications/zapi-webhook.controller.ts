import { FastifyReply, FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env';

/**
 * Receptor dos webhooks da Z-API (WhatsApp).
 *
 * SEC: a Z-API NÃO assina o payload nem manda cabeçalho de autenticação — a
 * documentação é explícita quanto a isso. A única defesa possível é um segredo
 * no próprio caminho da URL, que só nós e o painel da Z-API conhecemos. Por isso
 * o endpoint é `/api/webhooks/zapi/:secret`.
 *
 * Um endpoint só para os três eventos: a Z-API discrimina pelo campo `type`, e
 * assim há uma única URL para cadastrar em vez de três.
 */

/** `type` que a Z-API envia em cada callback. */
const TIPO_STATUS = 'MessageStatusCallback';
const TIPO_DESCONECTADO = 'DisconnectedCallback';
const TIPO_CONECTADO = 'ConnectedCallback';
/** "Ao enviar" no painel. O campo `error` só vem quando o envio FALHOU. */
const TIPO_ENVIO = 'DeliveryCallback';

/**
 * Compara em tempo constante.
 *
 * `===` em string vaza o tamanho do prefixo correto pelo tempo de resposta, o
 * que permite descobrir o segredo caractere a caractere. O buffer de tamanho
 * diferente é tratado antes porque `timingSafeEqual` lança nesse caso.
 */
function segredoConfere(recebido: string, esperado: string): boolean {
  const a = Buffer.from(recebido);
  const b = Buffer.from(esperado);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export class ZapiWebhookController {
  receive = async (
    req: FastifyRequest<{ Params: { secret: string } }>,
    reply: FastifyReply,
  ) => {
    const esperado = env.ZAPI_WEBHOOK_SECRET;

    // Sem segredo configurado o endpoint não existe. Melhor que aceitar
    // qualquer coisa por omissão de configuração.
    if (!esperado || !segredoConfere(req.params.secret, esperado)) {
      // 404 e não 401: quem errar o segredo não deve nem descobrir que há um
      // endpoint aqui.
      return reply.code(404).send({ message: 'Not found' });
    }

    const evento = req.body as Record<string, unknown> | null;
    const tipo = typeof evento?.type === 'string' ? evento.type : 'desconhecido';

    switch (tipo) {
      case TIPO_DESCONECTADO:
        // Nível de ERRO de propósito: instância caída derruba em silêncio o
        // login por PIN E os lembretes de agendamento. É o evento que alguém
        // precisa ver no monitoramento.
        req.log.error(
          { evento: tipo, motivo: evento?.error, instanceId: evento?.instanceId },
          'WhatsApp desconectado: login por PIN e lembretes estão fora do ar.',
        );
        break;

      case TIPO_CONECTADO:
        req.log.info({ evento: tipo }, 'WhatsApp reconectado.');
        break;

      case TIPO_ENVIO:
        // Dispara a CADA mensagem enviada, então o sucesso é silencioso — logar
        // todo envio encheria o log sem informar nada que já não saibamos (nós
        // é que mandamos). O que interessa é a falha, e ela se identifica pela
        // presença do campo `error`.
        if (evento?.error) {
          req.log.warn(
            { evento: tipo, motivo: evento.error },
            'Falha ao entregar mensagem no WhatsApp.',
          );
        }
        break;

      case TIPO_STATUS:
        // SEC/LGPD: o log leva só o status, NUNCA o telefone do destinatário.
        // Log de aplicação vai para serviço de terceiro e fica retido muito além
        // do necessário — não é lugar de dado pessoal.
        req.log.info(
          { evento: tipo, status: evento?.status },
          'Status de mensagem do WhatsApp.',
        );
        break;

      default:
        req.log.warn({ evento: tipo }, 'Webhook da Z-API com tipo não tratado.');
    }

    // A Z-API espera exatamente este corpo e o 200. Respondemos sempre com
    // sucesso, mesmo em evento não tratado: erro aqui faz a Z-API reenviar em
    // laço por algo que nunca vamos processar.
    return reply.code(200).send({ value: true });
  };
}

export const zapiWebhookController = new ZapiWebhookController();
