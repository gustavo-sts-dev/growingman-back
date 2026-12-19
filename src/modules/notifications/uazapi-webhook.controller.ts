import { FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../../config/env';
import { segredoConfere, algumSegredoConfere } from './segredo-webhook';
import { prismaBase } from '../../shared/plugins/prisma';
import { fingerprint } from '../../shared/utils/crypto';
import { agentService } from '../ai/services/agent.service';
import { whatsappService } from '../../shared/services/whatsapp.service';
import { runInBackground } from '../../shared/utils/background';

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
/** Mensagem RECEBIDA — a porta de entrada do agente de atendimento. */
const EVENTO_MENSAGEM = 'messages';

/**
 * Extrai remetente e texto de um evento de mensagem.
 *
 * A uazapi não fixa o formato e ele varia entre versões, então procuramos nos
 * lugares conhecidos em vez de assumir um caminho — mesma estratégia de
 * `estaConectado`. Devolve `null` para tudo que não seja texto de outra pessoa:
 * eco da nossa própria resposta, grupo, áudio, imagem, figurinha.
 */
function mensagemRecebida(evento: Record<string, any>): { de: string; texto: string } | null {
  const m = evento.message ?? evento.messages ?? evento.data ?? evento;
  if (!m || typeof m !== 'object') return null;

  // `fromMe` marca o eco do que NÓS mandamos. Sem esta checagem o agente
  // responderia à própria resposta, em laço, gastando cota até ela acabar.
  if (m.fromMe === true || m.key?.fromMe === true) return null;

  const chat: unknown = m.chatid ?? m.chatId ?? m.from ?? m.sender ?? m.key?.remoteJid;
  if (typeof chat !== 'string' || !chat) return null;
  // Grupo (@g.us) não é atendimento individual: responder ali expõe a conversa
  // a todo mundo e o agente não tem como saber com quem está falando.
  if (chat.includes('@g.us')) return null;

  const texto: unknown =
    m.text ?? m.body ?? m.content ?? m.conversation ?? m.message?.conversation;
  if (typeof texto !== 'string' || !texto.trim()) return null;

  return { de: chat.replace(/\D/g, ''), texto: texto.trim() };
}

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
    // Os DOIS servidores uazapi postam aqui, cada um com o segredo dele: o do
    // número do sistema e o das instâncias das barbearias. Qual chegou não muda
    // nada — quem identifica o evento é o token no corpo.
    //
    // Sem segredo nenhum configurado o endpoint não existe. 404 e não 401: quem
    // errar o segredo não deve nem descobrir que há um endpoint aqui.
    if (!algumSegredoConfere(req.params.secret)) {
      return reply.code(404).send({ message: 'Not found' });
    }

    const evento = (req.body ?? {}) as Record<string, any>;

    const token = typeof evento.token === 'string' ? evento.token : undefined;

    /*
     * De QUAL instância veio este evento?
     *
     * Duas origens legítimas desde que as barbearias passaram a plugar número
     * próprio: a instância do SISTEMA (UAZAPI_TOKEN) e a de cada barbearia
     * (Tenant.wa_instance_token). Antes daqui só existia a primeira, e o token
     * divergente era reprovado — o que agora barraria todo evento de barbearia.
     *
     * A busca é pelo HASH do token, não pelo token cifrado: o IV aleatório do
     * encrypt muda o ciphertext a cada gravação (ver crypto.ts#fingerprint).
     * `prismaBase` porque webhook não tem tenantStorage.
     */
    let tenantDoEvento: { id: string } | null = null;

    if (token) {
      const ehDoSistema = !!env.UAZAPI_TOKEN && segredoConfere(token, env.UAZAPI_TOKEN);

      if (!ehDoSistema) {
        tenantDoEvento = await prismaBase.tenant.findUnique({
          where: { wa_instance_token_hash: fingerprint(token) },
          select: { id: true },
        });

        if (!tenantDoEvento) {
          req.log.warn('Webhook da uazapi com token de instância desconhecido.');
          return reply.code(404).send({ message: 'Not found' });
        }
      }
    }

    const tipo = typeof evento.EventType === 'string' ? evento.EventType : 'desconhecido';

    switch (tipo) {
      case EVENTO_CONEXAO: {
        const conectado = estaConectado(evento);

        // Evento de uma barbearia: o estado dela é o que precisa ser gravado, e
        // não há nada de catastrófico a registrar — o envio dela cai no número
        // do sistema sozinho (ver WhatsappService.sendFromTenant).
        if (tenantDoEvento && conectado !== undefined) {
          await prismaBase.tenant
            .update({
              where: { id: tenantDoEvento.id },
              data: {
                whatsapp_session_status: conectado ? 'CONNECTED' : 'DISCONNECTED',
                ...(conectado ? { wa_connected_at: new Date() } : {}),
              },
            })
            .catch((erro) => req.log.error({ erro }, 'Falha ao gravar estado do WhatsApp da barbearia.'));

          req.log.info(
            { evento: tipo, tenantId: tenantDoEvento.id, conectado },
            'Conexão de WhatsApp de barbearia mudou de estado.',
          );
          break;
        }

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

      case EVENTO_MENSAGEM: {
        // Só instância de barbearia atende: o número do sistema manda PIN e
        // aviso, não conversa. Um agente atendendo no número da plataforma
        // falaria em nome de uma barbearia que não dá para identificar.
        if (!tenantDoEvento) break;

        const recebida = mensagemRecebida(evento);
        if (!recebida) break;

        // Solto de propósito: a uazapi reenvia o evento quando a resposta não é
        // 2xx, e o agente leva segundos. Na Vercel, `runInBackground` registra
        // a Promise com `waitUntil` para o runtime não congelar antes da resposta.
        runInBackground(
          atenderMensagem(tenantDoEvento.id, recebida.de, recebida.texto, req.log),
          (error) => {
            req.log.error(
              { err: error },
              'Falha inesperada no atendimento assíncrono do webhook uazapi.',
            );
          },
        );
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

/**
 * Responde a mensagem e devolve pelo WhatsApp da barbearia.
 *
 * Roda FORA do ciclo da requisição do webhook (ver a chamada acima). Por isso
 * cuida do próprio erro: não há ninguém acima para capturá-lo, e uma rejeição
 * solta derrubaria o processo.
 */
async function atenderMensagem(
  tenantId: string,
  de: string,
  texto: string,
  log: { info: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void },
): Promise<void> {
  try {
    const { texto: resposta, usouModelo } = await agentService.responder(tenantId, de, texto);

    // A resposta sai pelo número da barbearia, como toda conversa de
    // agendamento. Categoria UTILITY: é atendimento pedido pelo cliente.
    await whatsappService.sendFromTenant(tenantId, de, resposta, 'UTILITY');

    // SEC/LGPD: nem o telefone nem o texto vão para o log — ele sai para
    // serviço de terceiro e fica retido muito além do necessário.
    log.info({ tenantId, usouModelo }, 'Agente respondeu uma mensagem.');
  } catch (erro) {
    log.error({ tenantId, erro: String(erro) }, 'Falha ao atender mensagem no WhatsApp.');
  }
}
