import {
  DiscountOrigin,
  ReferralDiscountKind,
  ReferralDiscountStatus,
} from '@prisma/client';
import { addMonths } from 'date-fns';
import { prismaBase } from '../../../shared/plugins/prisma';
import { AppError } from '../../../shared/errors/AppError';
import {
  MAX_SIMULTANEOUS_DISCOUNTS,
  REFERRAL_DISCOUNT_MONTHS,
  REFERRAL_DISCOUNT_PERCENT,
  REFERRED_DISCOUNT_AMOUNT,
  resolveDiscountQueue,
  type DescontosAtivos,
} from '../referral-policy';

/**
 * Programa de indicação: quem traz uma barbearia nova ganha 10% de desconto na
 * própria mensalidade por 3 meses, até 5 simultâneos.
 *
 * Usa `prismaBase` (sem escopo de tenant) porque o programa é, por natureza,
 * entre tenants: registrar uma indicação toca a barbearia que indicou E a
 * indicada. Todo acesso filtra ids explicitamente.
 */

/**
 * Alfabeto do código de indicação, sem os caracteres que se confundem quando
 * alguém dita o código por telefone ou copia de um print: O/0, I/1, L.
 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;

function randomCode(): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

export class ReferralService {
  /**
   * Devolve o código do tenant, criando um na primeira vez.
   *
   * Gerado sob demanda e não no cadastro porque a maioria nunca vai indicar
   * ninguém — e código nunca usado é só superfície de colisão.
   *
   * A coluna é UNIQUE, então a corrida entre duas aberturas simultâneas da tela
   * termina em erro do banco, não em dois donos com o mesmo código. Por isso o
   * retry: a proteção é a constraint, não a sorte do sorteio.
   */
  async getOrCreateCode(tenantId: string): Promise<string> {
    const atual = await prismaBase.tenant.findUnique({
      where: { id: tenantId },
      select: { referral_code: true },
    });
    if (!atual) throw new AppError('Barbearia não encontrada', 404);
    if (atual.referral_code) return atual.referral_code;

    for (let tentativa = 0; tentativa < 5; tentativa++) {
      const code = randomCode();
      try {
        await prismaBase.tenant.update({
          where: { id: tenantId },
          data: { referral_code: code },
        });
        return code;
      } catch {
        // Colisão de código (P2002) ou corrida: sorteia outro.
      }
    }

    throw new AppError('Não foi possível gerar o código de indicação.', 500);
  }

  /**
   * O código corresponde a alguma barbearia?
   *
   * Existe separado de `registerReferral` porque o cadastro precisa saber disso
   * ANTES de o tenant existir: a assinatura no Asaas é criada com o valor já
   * calculado, e o bônus de boas-vindas só cumpre seu papel se estiver na
   * PRIMEIRA fatura. Depois de criada, mudar o valor exigiria refazer a cobrança.
   */
  async codigoValido(code: string): Promise<boolean> {
    const dono = await prismaBase.tenant.findUnique({
      where: { referral_code: code.trim().toUpperCase() },
      select: { id: true },
    });
    return dono !== null;
  }

  /**
   * Registra que `referredTenantId` entrou por indicação de quem detém `code`.
   *
   * Concede JÁ o bônus de boas-vindas de quem foi indicado (R$ 15 por 3 meses).
   * A recompensa de QUEM INDICOU, essa sim, só nasce quando o indicado paga
   * (`confirmReferral`) — senão bastaria abrir barbearias fantasma para zerar a
   * própria mensalidade.
   *
   * Devolve null em vez de lançar quando o código não existe: um código digitado
   * errado não pode derrubar um cadastro que, de resto, está correto.
   */
  async registerReferral(code: string, referredTenantId: string): Promise<string | null> {
    const referrer = await prismaBase.tenant.findUnique({
      where: { referral_code: code.trim().toUpperCase() },
      select: { id: true },
    });

    if (!referrer) return null;
    // Indicar a si mesmo seria desconto de graça.
    if (referrer.id === referredTenantId) return null;

    try {
      const referral = await prismaBase.referral.create({
        data: {
          referrer_tenant_id: referrer.id,
          referred_tenant_id: referredTenantId,
        },
      });

      /*
        Bônus de boas-vindas de quem FOI indicado: R$ 15 por 3 meses.

        Concedido AQUI, no cadastro, e não na confirmação do pagamento como a
        recompensa de quem indica. Os dois lados têm riscos opostos: premiar
        quem indica antes do pagamento convidaria a criar barbearias fantasma,
        enquanto o bônus de quem entra SÓ faz sentido se aparecer na PRIMEIRA
        fatura — é o incentivo para assinar, e chegar depois seria chegar tarde.

        Já nasce ATIVO e com prazo: é um só por barbearia (`referred_tenant_id`
        é único), então nunca disputa vaga na fila dos percentuais.
      */
      const agora = new Date();
      await prismaBase.referralDiscount.create({
        data: {
          tenant_id: referredTenantId,
          referral_id: referral.id,
          kind: ReferralDiscountKind.FIXED,
          amount: REFERRED_DISCOUNT_AMOUNT,
          status: ReferralDiscountStatus.ACTIVE,
          activated_at: agora,
          expires_at: addMonths(agora, REFERRAL_DISCOUNT_MONTHS),
        },
      });

      return referral.id;
    } catch {
      // `referred_tenant_id` é UNIQUE: a barbearia já foi indicada por alguém.
      return null;
    }
  }

  /**
   * O indicado pagou: o direito ao desconto nasce agora.
   *
   * Idempotente por `confirmed_at` — o webhook de pagamento pode chegar mais de
   * uma vez, e cada reprocessamento não pode virar um desconto novo.
   *
   * O desconto entra ATIVO se houver vaga, ou em fila se as 5 já estiverem
   * ocupadas. É aqui que "o prazo só corre quando está ativo" se materializa:
   * `expires_at` fica nulo enquanto o desconto espera.
   */
  async confirmReferral(referredTenantId: string, now: Date = new Date()): Promise<void> {
    const referral = await prismaBase.referral.findUnique({
      where: { referred_tenant_id: referredTenantId },
      select: { id: true, referrer_tenant_id: true, confirmed_at: true },
    });

    if (!referral || referral.confirmed_at) return;

    // Só os PERCENTUAIS disputam as cinco vagas. O bônus em reais de quem foi
    // indicado também mora nesta tabela, e conta-lo aqui roubaria uma vaga de
    // recompensa de quem indica — dois programas diferentes, um teto só.
    const ativos = await prismaBase.referralDiscount.count({
      where: {
        tenant_id: referral.referrer_tenant_id,
        status: ReferralDiscountStatus.ACTIVE,
        // Por ORIGEM, não por tipo: o desconto de piloto também é percentual, e
        // contá-lo aqui roubaria uma das cinco vagas de recompensa.
        origin: DiscountOrigin.REFERRAL_REWARD,
      },
    });

    const temVaga = ativos < MAX_SIMULTANEOUS_DISCOUNTS;

    await prismaBase.$transaction([
      prismaBase.referral.update({
        where: { id: referral.id },
        data: { confirmed_at: now },
      }),
      prismaBase.referralDiscount.create({
        data: {
          tenant_id: referral.referrer_tenant_id,
          referral_id: referral.id,
          percent: REFERRAL_DISCOUNT_PERCENT,
          status: temVaga ? ReferralDiscountStatus.ACTIVE : ReferralDiscountStatus.PENDING,
          activated_at: temVaga ? now : null,
          expires_at: temVaga ? addMonths(now, REFERRAL_DISCOUNT_MONTHS) : null,
        },
      }),
    ]);
  }

  /**
   * Desconto da barbearia piloto de lançamento.
   *
   * Mora nesta tabela, e não em colunas próprias no Tenant, para herdar o que já
   * funciona aqui: a varredura que expira no prazo e o reajuste da assinatura no
   * Asaas quando isso acontece. Sem `referral_id` — piloto não veio de indicação.
   *
   * Nasce ATIVO com prazo: não disputa a fila das cinco vagas, que é só da
   * recompensa de quem indica.
   */
  async grantLaunchDiscount(
    tenantId: string,
    percent: number,
    meses: number,
    now: Date = new Date(),
  ): Promise<void> {
    // Idempotente: reprocessar o cadastro não pode empilhar dois descontos.
    const jaTem = await prismaBase.referralDiscount.count({
      where: { tenant_id: tenantId, origin: DiscountOrigin.LAUNCH_PILOT },
    });
    if (jaTem > 0) return;

    await prismaBase.referralDiscount.create({
      data: {
        tenant_id: tenantId,
        origin: DiscountOrigin.LAUNCH_PILOT,
        kind: ReferralDiscountKind.PERCENT,
        percent,
        status: ReferralDiscountStatus.ACTIVE,
        activated_at: now,
        expires_at: addMonths(now, meses),
      },
    });
  }

  /** Descontos valendo AGORA para o tenant, separados por tipo. */
  async activeDiscounts(tenantId: string): Promise<DescontosAtivos> {
    const ativos = await prismaBase.referralDiscount.findMany({
      where: { tenant_id: tenantId, status: ReferralDiscountStatus.ACTIVE },
      select: { kind: true, percent: true, amount: true },
    });

    return {
      percents: ativos
        .filter((d) => d.kind === ReferralDiscountKind.PERCENT)
        .map((d) => d.percent),
      amounts: ativos
        .filter((d) => d.kind === ReferralDiscountKind.FIXED)
        .map((d) => Number(d.amount ?? 0)),
    };
  }

  /**
   * Expira o que venceu e promove a fila. Devolve os tenants afetados.
   *
   * Quem chama é responsável por ressincronizar o valor da assinatura desses
   * tenants no Asaas — a mensalidade mudou.
   *
   * Trabalha por tenant, e não em uma varredura global única, porque o teto de 5
   * é POR barbearia: decidir promoções misturando descontos de donos diferentes
   * daria a vaga de um ao outro.
   */
  async sweepDiscounts(now: Date = new Date()): Promise<string[]> {
    const candidatos = await prismaBase.referralDiscount.findMany({
      where: {
        status: ReferralDiscountStatus.ACTIVE,
        expires_at: { lte: now },
      },
      select: { tenant_id: true },
      distinct: ['tenant_id'],
    });

    const afetados: string[] = [];

    /*
      Descontos SEM fila que venceram: o bônus de quem entrou indicado e o da
      barbearia piloto.

      Nenhum dos dois passa por `resolveDiscountQueue` (não disputam vaga), e sem
      esta baixa explícita ficariam ATIVOS para sempre — descontando muito depois
      dos três meses combinados.
    */
    const semFilaVencidos = await prismaBase.referralDiscount.findMany({
      where: {
        origin: { in: [DiscountOrigin.REFERRED_BONUS, DiscountOrigin.LAUNCH_PILOT] },
        status: ReferralDiscountStatus.ACTIVE,
        expires_at: { lte: now },
      },
      select: { id: true, tenant_id: true },
    });

    if (semFilaVencidos.length > 0) {
      await prismaBase.referralDiscount.updateMany({
        where: { id: { in: semFilaVencidos.map((d) => d.id) } },
        data: { status: ReferralDiscountStatus.EXPIRED },
      });
      afetados.push(...semFilaVencidos.map((d) => d.tenant_id));
    }

    for (const { tenant_id } of candidatos) {
      // A fila é só da recompensa de indicação. Bônus de quem entrou e desconto
      // de piloto não têm fila: expiram sozinhos, logo abaixo.
      const doTenant = await prismaBase.referralDiscount.findMany({
        where: {
          tenant_id,
          origin: DiscountOrigin.REFERRAL_REWARD,
          status: { in: [ReferralDiscountStatus.ACTIVE, ReferralDiscountStatus.PENDING] },
        },
        select: { id: true, status: true, expires_at: true, created_at: true },
      });

      const { toExpire, toActivate } = resolveDiscountQueue(
        doTenant.map((d) => ({
          id: d.id,
          status: d.status as 'PENDING' | 'ACTIVE' | 'EXPIRED',
          expiresAt: d.expires_at,
          createdAt: d.created_at,
        })),
        now,
      );

      if (toExpire.length === 0 && toActivate.length === 0) continue;

      await prismaBase.$transaction([
        prismaBase.referralDiscount.updateMany({
          where: { id: { in: toExpire } },
          data: { status: ReferralDiscountStatus.EXPIRED },
        }),
        prismaBase.referralDiscount.updateMany({
          where: { id: { in: toActivate } },
          data: {
            status: ReferralDiscountStatus.ACTIVE,
            activated_at: now,
            // O prazo começa AGORA, não na conquista: é o que garante que quem
            // esperou na fila receba os 3 meses inteiros.
            expires_at: addMonths(now, REFERRAL_DISCOUNT_MONTHS),
          },
        }),
      ]);

      afetados.push(tenant_id);
    }

    // Um tenant pode ter tido bônus e percentual vencendo no mesmo passe.
    return [...new Set(afetados)];
  }

  /** Resumo para a tela do dono. */
  async summaryFor(tenantId: string) {
    const [code, discounts, indicacoes] = await Promise.all([
      this.getOrCreateCode(tenantId),
      prismaBase.referralDiscount.findMany({
        where: { tenant_id: tenantId },
        select: { id: true, kind: true, status: true, percent: true, amount: true, expires_at: true, created_at: true },
        orderBy: { created_at: 'asc' },
      }),
      prismaBase.referral.findMany({
        where: { referrer_tenant_id: tenantId },
        select: {
          id: true,
          confirmed_at: true,
          created_at: true,
          referred: { select: { name: true } },
        },
        orderBy: { created_at: 'desc' },
      }),
    ]);

    const ativos = discounts.filter((d) => d.status === ReferralDiscountStatus.ACTIVE);

    return {
      code,
      // Só os percentuais somam percentual; o bônus em reais vai em campo próprio,
      // senão R$ 15 apareceriam como "15%" na tela.
      discountPercent: ativos
        .filter((d) => d.kind === ReferralDiscountKind.PERCENT)
        .reduce((acc, d) => acc + d.percent, 0),
      /** Abatimento em reais de quem entrou por indicação. Zero para os demais. */
      discountAmount: ativos
        .filter((d) => d.kind === ReferralDiscountKind.FIXED)
        .reduce((acc, d) => acc + Number(d.amount ?? 0), 0),
      maxSimultaneous: MAX_SIMULTANEOUS_DISCOUNTS,
      discounts: discounts.map((d) => ({
        id: d.id,
        kind: d.kind,
        status: d.status,
        percent: d.percent,
        amount: d.amount === null ? null : Number(d.amount),
        expiresAt: d.expires_at,
      })),
      referrals: indicacoes.map((r) => ({
        id: r.id,
        // Só o nome da barbearia indicada. Dados do dono dela não são do
        // indicador — LGPD Art. 6º, III (necessidade).
        name: r.referred.name,
        confirmed: r.confirmed_at !== null,
        createdAt: r.created_at,
      })),
    };
  }
}

export const referralService = new ReferralService();
