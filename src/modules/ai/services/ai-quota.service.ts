import { prismaBase } from '../../../shared/plugins/prisma';
import { env } from '../../../config/env';

/**
 * Cota de conversas do agente de IA, e o que responder quando ela acaba.
 *
 * A unidade é CONVERSA, não agendamento: o agente responde quem mandar mensagem
 * — preço, horário de funcionamento, desmarcação, engano — e só parte delas vira
 * agendamento. Como o custo do modelo segue a conversa, contar agendamento e
 * pagar conversa seria assumir a diferença como prejuízo.
 *
 * A cota é derivada por COUNT no período, não por um contador incrementado. Um
 * contador desanda em qualquer crash entre "gastei" e "somei", e reconciliar
 * depois é impossível; o COUNT é sempre a verdade, e o índice
 * (tenant_id, created_at) torna a consulta barata.
 */

export interface EstadoCota {
  /** Cota mensal contratada. 0 = agente desligado para esta barbearia. */
  limite: number;
  usadas: number;
  restantes: number;
  /** `false` quando a cota acabou — ou nunca existiu. */
  podeAtender: boolean;
}

/** Início do mês corrente no fuso da barbearia. */
function inicioDoMes(): Date {
  const agora = new Date();
  const ymd = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(agora);

  // Dia 1 do mês corrente, meia-noite no fuso da barbearia. Usar UTC aqui faria
  // a cota virar às 21h do último dia do mês, dando um dia extra de graça.
  const [ano, mes] = ymd.split('-');
  return new Date(`${ano}-${mes}-01T00:00:00.000-03:00`);
}

export class AiQuotaService {
  async estado(tenantId: string): Promise<EstadoCota> {
    const tenant = await prismaBase.tenant.findUnique({
      where: { id: tenantId },
      select: { ai_monthly_quota: true },
    });

    const limite = tenant?.ai_monthly_quota ?? 0;
    if (limite <= 0) {
      return { limite: 0, usadas: 0, restantes: 0, podeAtender: false };
    }

    const usadas = await prismaBase.aiConversation.count({
      where: { tenant_id: tenantId, created_at: { gte: inicioDoMes() } },
    });

    const restantes = Math.max(limite - usadas, 0);
    return { limite, usadas, restantes, podeAtender: restantes > 0 };
  }

  /**
   * Conversa já em andamento com este número neste mês?
   *
   * Importa para a cobrança: sem isto, cada mensagem nova do mesmo cliente
   * abriria uma conversa e consumiria uma unidade — o cliente que manda "oi",
   * "quero cortar" e "sábado" em três mensagens gastaria três conversas de uma
   * que é só uma.
   */
  async conversaAberta(tenantId: string, clientPhone: string, janelaHoras = 6) {
    const desde = new Date(Date.now() - janelaHoras * 60 * 60 * 1000);
    return prismaBase.aiConversation.findFirst({
      where: {
        tenant_id: tenantId,
        client_phone: clientPhone,
        updated_at: { gte: desde },
      },
      orderBy: { updated_at: 'desc' },
    });
  }

  /**
   * Abre uma conversa e consome uma unidade da cota.
   *
   * Devolve `null` quando não há cota — o chamador responde o fallback e NÃO
   * chama o modelo. É aqui que o custo é contido: um agente que responde antes
   * de checar já gastou o token que a checagem existia para evitar.
   */
  async abrirConversa(tenantId: string, clientPhone: string) {
    const cota = await this.estado(tenantId);
    if (!cota.podeAtender) return null;

    return prismaBase.aiConversation.create({
      data: { tenant_id: tenantId, client_phone: clientPhone },
    });
  }

  /** Soma o consumo de um turno. Os tokens existem para conferir a fatura. */
  async registrarTurno(
    conversaId: string,
    tokens: { entrada: number; saida: number },
  ): Promise<void> {
    await prismaBase.aiConversation.update({
      where: { id: conversaId },
      data: {
        turns: { increment: 1 },
        input_tokens: { increment: tokens.entrada },
        output_tokens: { increment: tokens.saida },
      },
    });
  }

  /** Marca que a conversa virou agendamento — é o numerador da conversão. */
  async marcarConvertida(conversaId: string): Promise<void> {
    await prismaBase.aiConversation.update({
      where: { id: conversaId },
      data: { converted: true },
    });
  }

  /**
   * Resposta quando a cota acabou (ou o agente está desligado).
   *
   * Não é um "não posso te atender": entrega os dois caminhos que resolvem sem
   * IA — o link de agendamento, que faz o serviço inteiro sozinho, e um humano
   * para quem prefere falar. Custo zero em token, que é o ponto.
   *
   * `barberProfileId` restringe ao barbeiro de quem a conversa tratava, quando o
   * agente souber; sem ele, qualquer barbeiro ativo com telefone serve.
   */
  async mensagemDeFallback(tenantId: string, barberProfileId?: string): Promise<string> {
    const [tenant, contato] = await Promise.all([
      prismaBase.tenant.findUnique({
        where: { id: tenantId },
        select: { name: true, slug: true, custom_domain: true },
      }),
      this.telefoneDeContato(tenantId, barberProfileId),
    ]);

    const linhas = [
      `Oi! Aqui é da ${tenant?.name ?? 'barbearia'}.`,
      '',
      `Para marcar seu horário agora: ${this.linkDeAgendamento(tenant)}`,
    ];

    if (contato) {
      linhas.push('', `Prefere falar com a gente? ${formatarTelefone(contato.phone)} (${contato.name}).`);
    }

    return linhas.join('\n');
  }

  /**
   * Link público de agendamento. Domínio próprio quando existe — é o endereço
   * que o cliente reconhece, e um link estranho num WhatsApp parece golpe.
   */
  private linkDeAgendamento(
    tenant: { slug: string; custom_domain: string | null } | null,
  ): string {
    if (!tenant) return '';
    if (tenant.custom_domain) return `https://${tenant.custom_domain}/agendar`;

    const base = (env.SITE_URL || '').replace(/\/+$/, '');
    return `${base}/${tenant.slug}/agendar`;
  }

  /**
   * Um barbeiro de verdade para o cliente falar.
   *
   * Só barbeiro ATIVO e com telefone — mandar o cliente procurar quem saiu da
   * equipe é pior que não dar número nenhum. Preferimos o barbeiro da conversa
   * quando o agente sabe de quem se trata; senão, o primeiro ativo serve.
   */
  private async telefoneDeContato(
    tenantId: string,
    barberProfileId?: string,
  ): Promise<{ name: string; phone: string } | null> {
    if (barberProfileId) {
      const alvo = await prismaBase.barberProfile.findFirst({
        where: { id: barberProfileId, tenant_id: tenantId, is_active: true },
        select: { user: { select: { name: true, phone: true } } },
      });
      if (alvo?.user.phone) return { name: alvo.user.name, phone: alvo.user.phone };
    }

    const qualquer = await prismaBase.barberProfile.findFirst({
      where: {
        tenant_id: tenantId,
        is_active: true,
        user: { phone: { not: null } },
      },
      select: { user: { select: { name: true, phone: true } } },
      orderBy: { id: 'asc' },
    });

    return qualquer?.user.phone
      ? { name: qualquer.user.name, phone: qualquer.user.phone }
      : null;
  }
}

/** (00) 00000-0000 — o número vai para um humano ler, não para uma API. */
function formatarTelefone(phone: string): string {
  const d = phone.replace(/\D/g, '').replace(/^55/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return phone;
}

export const aiQuotaService = new AiQuotaService();
