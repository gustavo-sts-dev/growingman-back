import type { Prisma } from '@prisma/client';

/**
 * Quem é BARBEIRO, e quem a barbearia PAGA para ter. São perguntas diferentes,
 * e passaram a ter respostas diferentes quando o dono ganhou o direito de
 * atender sem virar mais uma linha na fatura.
 */

/**
 * O que faz alguém ser barbeiro.
 *
 * Era `role: 'BARBER'`. Deixou de servir: o dono que atende precisa continuar
 * com `role: 'TENANT_ADMIN'` — trocar o papel dele custaria o acesso ao painel —
 * mas é um profissional agendável como qualquer outro. Quem responde "atende?"
 * é o PERFIL, não o papel: papel é permissão de acesso, perfil é ofício.
 *
 * Existe como fragmento único porque a resposta precisa ser a mesma na lista de
 * barbeiros, na disponibilidade e na criação do agendamento. Divergir aqui é
 * como o dono aparece na vitrine e some da agenda — ou o contrário.
 */
export const EH_BARBEIRO: Prisma.UserWhereInput = {
  barber_profile: { isNot: null },
};

/**
 * Perfis que SOMAM na mensalidade.
 *
 * O dono não soma: ele já paga a base da barbearia, e cobrar de novo por ele
 * seria cobrar duas vezes pela mesma pessoa. Todo o resto soma.
 *
 * A regra olha `TENANT_ADMIN` e não "qualquer papel que não seja BARBER" de
 * propósito: fosse assim, dar perfil a uma recepcionista viraria profissional
 * de graça. Não há brecha pelo caminho oposto — o cadastro de barbeiro sempre
 * cria `role: 'BARBER'`, e o único TENANT_ADMIN de uma barbearia nasce no
 * cadastro dela.
 */
export const PERFIL_COBRAVEL: Prisma.BarberProfileWhereInput = {
  is_active: true,
  user: { role: { not: 'TENANT_ADMIN' } },
};
