import { prismaBase } from '../plugins/prisma';

/**
 * Registro de mensagens enviadas (ver model WhatsappMessageLog).
 *
 * Categoria é declarada pelo CHAMADOR e não inferida do texto: a diferença entre
 * lembrete e campanha não está na mensagem, está na intenção — e é ela que
 * determina custo, risco de banimento e, adiante, o que entra ou não na cota.
 */

/** Lembrete, confirmação, PIN — mensagem que o cliente espera receber. */
export type CategoriaMensagem = 'UTILITY' | 'MARKETING';

/** De qual número saiu de fato. */
export type OrigemMensagem = 'TENANT' | 'SYSTEM';

export interface RegistroEnvio {
  tenantId: string;
  categoria: CategoriaMensagem;
  origem: OrigemMensagem;
  enviada: boolean;
}

export interface LedgerMensagens {
  registrar(registro: RegistroEnvio): Promise<void>;
}

export class LedgerMensagensPrisma implements LedgerMensagens {
  async registrar(registro: RegistroEnvio): Promise<void> {
    // `prismaBase`: o caminho de envio roda em worker (lembrete) e em requisição
    // (PIN). WhatsappMessageLog TEM tenant_id, então o cliente estendido exigiria
    // tenantStorage — que no worker não existe, e o registro morreria lá.
    await prismaBase.whatsappMessageLog.create({
      data: {
        tenant_id: registro.tenantId,
        category: registro.categoria,
        origin: registro.origem,
        sent: registro.enviada,
      },
    });
  }
}

export const ledgerMensagens = new LedgerMensagensPrisma();
