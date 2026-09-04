import Anthropic from '@anthropic-ai/sdk';
import { env } from '../../../config/env';
import { prismaBase } from '../../../shared/plugins/prisma';
import { getBrazilianYMD } from '../../../shared/utils/timezone';
import { aiQuotaService, AiQuotaService } from './ai-quota.service';
import { agentTools, AgentTools, FERRAMENTAS, type ContextoAgente } from './agent-tools';

/**
 * Agente de atendimento por WhatsApp.
 *
 * Claude Haiku 4.5 — escolhido pela conta, não pela capacidade: a R$ 30/mês por
 * barbearia, cada conversa precisa custar menos de ~R$ 0,10, e só a faixa mais
 * barata cabe nisso. Um modelo de fronteira sairia ~2,5x o preço da assinatura.
 *
 * Toda regra de negócio vive nas ferramentas, que por sua vez delegam para os
 * serviços que a página pública já usa. O modelo conversa e decide QUANDO agir;
 * ele nunca decide o que é um horário válido.
 */

const MODELO = 'claude-haiku-4-5';

/**
 * Quantas idas ao modelo por mensagem recebida.
 *
 * Um agendamento normal gasta 3–4 (listar serviços → listar barbeiros →
 * consultar horários → criar). O teto existe para o caso patológico: modelo em
 * laço chamando a mesma ferramenta, que sem limite consumiria a conversa inteira
 * de uma vez.
 */
const MAX_RODADAS = 8;

/** Resposta curta: WhatsApp não é lugar de parágrafo, e saída custa 5x a entrada. */
const MAX_TOKENS = 700;

function promptDoSistema(barbearia: string, hoje: string, cliente?: string): string {
  return [
    `Você atende no WhatsApp da ${barbearia}, uma barbearia. Fala como um atendente brasileiro: direto, cordial, sem formalidade excessiva.`,
    '',
    `Hoje é ${hoje}. Use esta data para resolver "amanhã", "sábado", "semana que vem".`,
    cliente ? `Você está falando com ${cliente}, que já é cliente da casa.` : '',
    '',
    'Seu trabalho é marcar horário. Como:',
    '- Descubra o que a pessoa quer cortar, com quem e quando.',
    '- SEMPRE consulte horários pela ferramenta antes de oferecer qualquer um. Nunca invente, nunca ofereça horário que não veio da lista.',
    '- Confirme serviço, barbeiro, dia e hora com a pessoa ANTES de marcar. Depois de marcar, avise que está confirmado.',
    '- Se não souber o nome dela, pergunte antes de marcar.',
    '',
    'Regras de conversa:',
    '- Mensagens curtas, de uma ou duas frases. É WhatsApp.',
    '- Sem markdown, sem listas com marcador, sem negrito. Texto puro.',
    '- Se pedirem algo que você não faz (cancelar, remarcar, falar de preço que não está na lista, reclamação), diga que vai chamar alguém da equipe. Não invente resposta.',
    '- Nunca prometa horário sem ter marcado de fato.',
  ]
    .filter(Boolean)
    .join('\n');
}

export interface RespostaAgente {
  /** O que mandar de volta ao cliente. Sempre há algo. */
  texto: string;
  /** `false` quando veio do fallback — nenhum token foi gasto. */
  usouModelo: boolean;
}

export class AgentService {
  private cliente: Anthropic | null = null;

  constructor(
    private readonly quota: AiQuotaService = aiQuotaService,
    private readonly tools: AgentTools = agentTools,
  ) {}

  get configurado(): boolean {
    return !!env.ANTHROPIC_API_KEY;
  }

  private sdk(): Anthropic {
    if (!this.cliente) {
      this.cliente = new Anthropic({
        apiKey: env.ANTHROPIC_API_KEY,
        // Vazio = Anthropic direto. Preenchido, aponta para um endpoint
        // compatível (OpenRouter), que custa a margem do intermediário.
        ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}),
      });
    }
    return this.cliente;
  }

  /**
   * Responde uma mensagem recebida.
   *
   * Nunca lança e nunca devolve vazio: cliente sem resposta no WhatsApp é o pior
   * desfecho possível, pior que uma resposta genérica. Qualquer caminho de falha
   * — sem chave, sem cota, modelo fora do ar, ferramenta quebrada — termina no
   * mesmo fallback com link de agendamento e telefone do barbeiro.
   */
  async responder(
    tenantId: string,
    clientPhone: string,
    texto: string,
  ): Promise<RespostaAgente> {
    if (!this.configurado) {
      return { texto: await this.quota.mensagemDeFallback(tenantId), usouModelo: false };
    }

    // Diálogo em andamento? Reaproveitar não consome cota nova — o cliente que
    // manda três mensagens seguidas está numa conversa, não em três.
    let conversa = await this.quota.conversaAberta(tenantId, clientPhone);
    if (!conversa) {
      conversa = await this.quota.abrirConversa(tenantId, clientPhone);
    }

    // Sem cota: o fallback responde e o modelo NÃO é chamado. Checar depois de
    // responder gastaria justamente o token que a checagem evita.
    if (!conversa) {
      return { texto: await this.quota.mensagemDeFallback(tenantId), usouModelo: false };
    }

    try {
      const resultado = await this.conversar(tenantId, clientPhone, texto, conversa);
      return { texto: resultado, usouModelo: true };
    } catch (erro) {
      console.error('[Agente] Falha ao responder:', erro);
      return { texto: await this.quota.mensagemDeFallback(tenantId), usouModelo: false };
    }
  }

  /** O laço de ferramentas. Só é chamado com cota e chave garantidas. */
  private async conversar(
    tenantId: string,
    clientPhone: string,
    texto: string,
    conversa: { id: string; history: unknown },
  ): Promise<string> {
    const [barbearia, cliente] = await Promise.all([
      prismaBase.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      prismaBase.user.findFirst({
        where: { tenant_id: tenantId, phone: clientPhone, role: 'CLIENT' },
        select: { name: true },
      }),
    ]);

    const ctx: ContextoAgente = { tenantId, clientPhone, clientName: cliente?.name };
    const sistema = promptDoSistema(
      barbearia?.name ?? 'barbearia',
      getBrazilianYMD(),
      cliente?.name,
    );

    const historico = Array.isArray(conversa.history) ? (conversa.history as any[]) : [];
    const mensagens: any[] = [...historico, { role: 'user', content: texto }];

    let entrada = 0;
    let saida = 0;
    let resposta = '';

    for (let rodada = 0; rodada < MAX_RODADAS; rodada++) {
      const r = await this.sdk().messages.create({
        model: MODELO,
        max_tokens: MAX_TOKENS,
        // O prefixo (instruções + definição das ferramentas) é idêntico em todo
        // turno e domina a entrada. Cacheá-lo é o que faz a conversa caber no
        // preço: sem isso, cada turno paga o prompt inteiro de novo.
        system: [{ type: 'text', text: sistema, cache_control: { type: 'ephemeral' } }],
        tools: FERRAMENTAS as any,
        messages: mensagens,
      });

      entrada += r.usage.input_tokens;
      saida += r.usage.output_tokens;

      const textos = r.content.filter((c): c is any => c.type === 'text').map((c) => c.text);
      if (textos.length) resposta = textos.join('\n').trim();

      const chamadas = r.content.filter((c): c is any => c.type === 'tool_use');
      if (!chamadas.length) break;

      mensagens.push({ role: 'assistant', content: r.content });

      // TODOS os resultados voltam numa ÚNICA mensagem de usuário. Separá-los
      // ensina o modelo a parar de pedir ferramentas em paralelo.
      const resultados = await Promise.all(
        chamadas.map(async (chamada) => ({
          type: 'tool_result' as const,
          tool_use_id: chamada.id,
          content: JSON.stringify(await this.tools.executar(chamada.name, chamada.input, ctx)),
        })),
      );
      mensagens.push({ role: 'user', content: resultados });

      // Agendou de fato: é o numerador da taxa de conversão, o dado que decide
      // se cobrar por conversa continua sendo o modelo certo de preço.
      if (chamadas.some((c) => c.name === 'criar_agendamento')) {
        await this.quota.marcarConvertida(conversa.id).catch(() => {});
      }
    }

    await this.persistir(conversa.id, mensagens, resposta, { entrada, saida });

    // Modelo que só chamou ferramentas e não escreveu nada deixaria o cliente
    // no vácuo. Raro, mas o silêncio é inaceitável.
    return resposta || (await this.quota.mensagemDeFallback(tenantId));
  }

  private async persistir(
    conversaId: string,
    mensagens: any[],
    resposta: string,
    tokens: { entrada: number; saida: number },
  ): Promise<void> {
    const historico = resposta
      ? [...mensagens, { role: 'assistant', content: resposta }]
      : mensagens;

    try {
      await prismaBase.aiConversation.update({
        where: { id: conversaId },
        data: {
          // Só as últimas trocas: histórico sem teto faz o custo do turno crescer
          // sem limite, e conversa de agendamento não precisa de memória longa.
          history: historico.slice(-20) as any,
          turns: { increment: 1 },
          input_tokens: { increment: tokens.entrada },
          output_tokens: { increment: tokens.saida },
        },
      });
    } catch (erro) {
      console.error('[Agente] Falha ao gravar a conversa:', erro);
    }
  }
}

export const agentService = new AgentService();
