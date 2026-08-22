import { FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../../config/env';
import { segredoConfere } from './segredo-webhook';

/**
 * Receptor dos webhooks da uazapi (WhatsApp) — o provedor de RESERVA da Z-API.
 *
 * SEC: mesma situação da Z-API, a uazapi não assina o payload. A defesa é o
 * segredo no caminho (`/api/webhooks/uazapi/:secret`), então o endpoint só
 * existe quando UAZAPI_WEBHOOK_SECRET está configurado.
 *
 * SEC (2ª camada): diferente da Z-API, a uazapi manda o token da instância no
 * CORPO (campo `token`). Quando ele vem, é conferido contra UAZAPI_TOKEN — quem
 * descobrir a URL ainda precisaria do token para forjar um evento. Ausência não
 * reprova: nem todo evento documenta esse campo, e derrubar um `connection`
 * legítimo por causa disso derrotaria o propósito do endpoint.
 *
 * Um endpoint só para todos os eventos: a uazapi discrimina pelo campo
 * `EventType` do corpo. Isso exige `addUrlEvents: false` na configuração — com
 * ele ligado a uazapi anexa `/<evento>` à URL e nada mais bate nesta rota.
 */

/** Valores de `EventType`, iguais aos nomes usados ao assinar os eventos. */
const EVENTO_CONEXAO = 'connection';
const EVENTO_STATUS_MENSAGEM = 'messages_update';

/**
 * A uazapi não documenta o formato interno de cada evento (o corpo é um mapa
 * livre). O estado da conexão aparece nos mesmos campos que `GET /instance/status`
 * usa, então procuramos por eles em vez de fixar um caminho só — e o evento cru
 * fica no log quando nenhum é reconhecido, para ajustar depois da primeira
 * entrega real.
 */
function estaConectado(evento: Record<string, any>): boolean | undefined {
  const fontes = [evento, evento.instance, evento.status, evento.data];

  for (const fonte of fontes) {
    if (!fonte || typeof fonte !== 'object') continue;
    if (typeof fonte.connected === 'boolean') return fonte.connected;
    if (typeof fonte.loggedIn === 'boolean') return fonte.loggedIn;
    if (typeof fonte.status === 'string') {
      if (fonte.status === 'connected') return true;
      if (fonte.status === 'disconnected') return false;
    }
  }

  return undefined;
}

export class UazapiWebhookController {
  receive = async (
    req: FastifyRequest<{ Params: { secret: string } }>,
    reply: FastifyReply,
  ) => {
    const esperado = env.UAZAPI_WEBHOOK_SECRET;

    // Sem segredo configurado o endpoint não existe. 404 e não 401: quem errar
    // o segredo não deve nem descobrir que há um endpoint aqui.
    if (!esperado || !segredoConfere(req.params.secret, esperado)) {
      return reply.code(404).send({ message: 'Not found' });
    }

    const evento = (req.body ?? {}) as Record<string, any>;

    const token = typeof evento.token === 'string' ? evento.token : undefined;
    if (token && env.UAZAPI_TOKEN && !segredoConfere(token, env.UAZAPI_TOKEN)) {
      req.log.warn('Webhook da uazapi com token de instância divergente.');
      return reply.code(404).send({ message: 'Not found' });
    }

    const tipo = typeof evento.EventType === 'string' ? evento.EventType : 'desconhecido';

    switch (tipo) {
      case EVENTO_CONEXAO: {
        const conectado = estaConectado(evento);

        if (conectado === false) {
          // Nível de ERRO de propósito: com a Z-API já fora do ar (é o que faz
          // a uazapi entrar em jogo), perder a reserva derruba de vez o login
          // por PIN E os lembretes. É o evento que alguém precisa ver.
          req.log.error(
            { evento: tipo },
            'uazapi desconectada: o fallback do WhatsApp está fora do ar.',
          );
        } else if (conectado === true) {
          req.log.info({ evento: tipo }, 'uazapi reconectada.');
        } else {
          // Formato não reconhecido: logamos o evento inteiro justamente para
          // descobrir onde a uazapi põe o estado. Não há telefone de cliente em
          // evento de conexão — o dado aqui é da nossa própria instância.
          req.log.warn(
            { evento: tipo, corpo: evento },
            'Evento de conexão da uazapi em formato não reconhecido.',
          );
        }
        break;
      }

      case EVENTO_STATUS_MENSAGEM:
        // SEC/LGPD: só o status, NUNCA o telefone do destinatário nem o texto.
        // Log de aplicação vai para serviço de terceiro e fica retido muito além
        // do necessário — não é lugar de dado pessoal.
        req.log.info(
          { evento: tipo, status: evento.message?.status ?? evento.status },
          'Status de mensagem do WhatsApp (uazapi).',
        );
        break;

      default:
        req.log.warn({ evento: tipo }, 'Webhook da uazapi com tipo não tratado.');
    }

    // Respondemos 200 sempre, mesmo em evento não tratado: a uazapi tenta de
    // novo (3 vezes) quando a resposta não é 2xx, e não faz sentido reprocessar
    // algo que nunca vamos usar.
    return reply.code(200).send({ value: true });
  };
}

export const uazapiWebhookController = new UazapiWebhookController();
