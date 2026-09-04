import { prisma } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';

/**
 * Leitura das conversas do agente, para a dona da barbearia conferir.
 *
 * Existe porque sem isto o atendimento automático é uma caixa-preta: quando um
 * cliente diz "o robô me falou que tinha vaga às 15h", ela não tem onde olhar —
 * e a dúvida vira chamado de suporte para a plataforma.
 *
 * Mostra só o que foi CONVERSADO: as chamadas de ferramenta e seus resultados
 * ficam de fora. Elas são ruído para quem quer saber o que foi dito, e expõem
 * ids internos sem nenhum ganho.
 */

export interface ResumoConversa {
  id: string;
  clientPhone: string;
  /** Nome do cliente quando ele está cadastrado. */
  clientName: string | null;
  turns: number;
  /** Virou agendamento? */
  converted: boolean;
  startedAt: Date;
  lastAt: Date;
  /** Primeira fala do cliente, para dar contexto na lista. */
  preview: string | null;
}

export interface FalaConversa {
  autor: 'cliente' | 'agente';
  texto: string;
}

const PAGINA_PADRAO = 30;
const PAGINA_MAX = 100;

/** Só o texto: `content` pode ser string ou blocos com ferramenta no meio. */
function textoDe(content: unknown): string | null {
  if (typeof content === 'string') return content.trim() || null;
  if (!Array.isArray(content)) return null;

  const partes = content
    .filter((b): b is { type: string; text: string } =>
      !!b && typeof b === 'object' && (b as any).type === 'text' && typeof (b as any).text === 'string',
    )
    .map((b) => b.text.trim())
    .filter(Boolean);

  return partes.length ? partes.join('\n') : null;
}

/** Converte o histórico cru em falas legíveis, descartando ferramenta. */
export function falasDe(history: unknown): FalaConversa[] {
  if (!Array.isArray(history)) return [];

  const falas: FalaConversa[] = [];
  for (const msg of history) {
    if (!msg || typeof msg !== 'object') continue;
    const { role, content } = msg as { role?: string; content?: unknown };
    if (role !== 'user' && role !== 'assistant') continue;

    const texto = textoDe(content);
    if (!texto) continue; // resultado de ferramenta: nada a mostrar

    falas.push({ autor: role === 'user' ? 'cliente' : 'agente', texto });
  }
  return falas;
}

export class ConversationLogService {
  async listar(tenantId: string, params: { page?: number; limit?: number } = {}) {
    const page = params.page && params.page > 0 ? Math.floor(params.page) : 1;
    const limit = Math.min(
      params.limit && params.limit > 0 ? Math.floor(params.limit) : PAGINA_PADRAO,
      PAGINA_MAX,
    );

    const where = { tenant_id: tenantId };

    const [linhas, total] = await Promise.all([
      prisma.aiConversation.findMany({
        where,
        orderBy: { updated_at: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.aiConversation.count({ where }),
    ]);

    // O nome não está na conversa (ela guarda o telefone, que é a identidade).
    // Uma consulta para todos os telefones da página, não uma por linha.
    const telefones = [...new Set(linhas.map((l) => l.client_phone))];
    const clientes = telefones.length
      ? await prisma.user.findMany({
          where: { tenant_id: tenantId, role: 'CLIENT', phone: { in: telefones } },
          select: { phone: true, name: true },
        })
      : [];
    const nomePorTelefone = new Map(clientes.map((c) => [c.phone, c.name]));

    const conversas: ResumoConversa[] = linhas.map((l) => {
      const falas = falasDe(l.history);
      return {
        id: l.id,
        clientPhone: l.client_phone,
        clientName: nomePorTelefone.get(l.client_phone) ?? null,
        turns: l.turns,
        converted: l.converted,
        startedAt: l.created_at,
        lastAt: l.updated_at,
        preview: falas.find((f) => f.autor === 'cliente')?.texto ?? null,
      };
    });

    return {
      conversas,
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    };
  }

  /** Transcrição de uma conversa. */
  async transcricao(tenantId: string, id: string) {
    // SEC: o tenant entra no `where`, não numa checagem depois — id de outra
    // barbearia simplesmente não é encontrado.
    const conversa = await prisma.aiConversation.findFirst({
      where: { id, tenant_id: tenantId },
    });
    if (!conversa) throw new AppError('Conversa não encontrada', 404);

    return {
      id: conversa.id,
      clientPhone: conversa.client_phone,
      turns: conversa.turns,
      converted: conversa.converted,
      startedAt: conversa.created_at,
      lastAt: conversa.updated_at,
      falas: falasDe(conversa.history),
    };
  }
}

export const conversationLogService = new ConversationLogService();
