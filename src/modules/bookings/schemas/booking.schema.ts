import { z } from 'zod';

/** Mesmo formato de uuid usado no restante do módulo. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Teto de serviços num mesmo agendamento (corte + barba + sobrancelha, p.ex.).
 *
 * Existe por dois motivos, não por estética: cada serviço soma na duração, e um
 * agendamento longo demais engole a agenda do barbeiro; e o tempo total precisa
 * caber no expediente, senão o cliente escolhe algo que nunca terá horário.
 */
export const MAX_SERVICES_PER_BOOKING = 3;

/**
 * Teto de produtos levados junto com o atendimento.
 *
 * Não é uma loja: é a prateleira do balcão. Sem teto, um POST forjado poderia
 * pedir mil itens e a validação de estoque viraria mil consultas.
 */
export const MAX_PRODUCTS_PER_BOOKING = 5;

/**
 * Unifica `serviceId` (legado, um só) e `serviceIds` (atual, até três) num
 * array. Duplicatas são removidas: pedir o mesmo corte duas vezes é engano de
 * clique, e cobrar em dobro por isso seria pior que ignorar.
 */
export function normalizeServiceIds(input: {
  serviceId?: string;
  serviceIds?: string[];
}): string[] {
  const brutos = input.serviceIds?.length ? input.serviceIds : input.serviceId ? [input.serviceId] : [];
  return [...new Set(brutos)];
}

/**
 * Duas formas de identificar o cliente:
 *  - `clientId` — o painel escolhe alguém JÁ CADASTRADO na lista.
 *  - `customerName` + `customerPhone` — a página pública, onde o cliente se
 *    identifica pelo telefone (que é a identidade; ver findClientByPhone).
 *
 * Antes só existia o segundo caminho, e o painel contornava mandando nome/telefone
 * VAZIOS e o id enfiado em `notes` ("Cliente ID: ..."), o que o Zod barrava com
 * "Too small". `superRefine` exige um dos dois — sem afrouxar o mínimo de nenhum.
 */
export const createBookingSchema = z
  .object({
    // A página pública não tem sessão e manda o tenant no body. Precisa estar
    // declarado aqui: o Zod faz strip de chaves desconhecidas, então sem isso o
    // campo era descartado antes do controller e a rota caía em "Tenant ID é
    // obrigatório". No fluxo autenticado vem do JWT e o body pode omiti-lo.
    // SEC: todos estes são colunas @db.Uuid. Sem `.uuid()` aqui, string
    // qualquer descia até o Postgres e voltava como 500 — e esta é a rota
    // pública de agendamento, ou seja, erro de servidor de graça para quem
    // quisesse. Com o formato validado, vira 400.
    tenantId: z.string().uuid().optional(),
    clientId: z.string().uuid().optional(),
    // Teto casado com as colunas: User.name é VarChar(255), User.phone é VarChar(20).
    customerName: z.string().min(3).max(255).optional(),
    customerPhone: z.string().min(10).max(20).optional(),
    barberId: z.string().uuid(),
    // Um agendamento pode combinar até MAX_SERVICES_PER_BOOKING serviços (corte
    // + barba, por exemplo). `serviceId` continua aceito porque clientes com o
    // bundle antigo em cache ainda o enviam; `normalizeServiceIds` unifica os
    // dois num array só, e daí para baixo existe uma forma só.
    serviceId: z.string().uuid().optional(),
    serviceIds: z
      .array(z.string().uuid())
      .min(1)
      .max(MAX_SERVICES_PER_BOOKING, `Escolha no máximo ${MAX_SERVICES_PER_BOOKING} serviços.`)
      .optional(),
    // parseBrazilianDateTime monta `${date}T${time}:00.000-03:00`. Data fora do
    // formato virava `Invalid Date`, passava batido pela checagem de passado
    // (NaN em comparação é sempre false) e só estourava no Prisma.
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar em AAAA-MM-DD'),
    time: z.string().regex(/^\d{2}:\d{2}$/, 'Invalid time HH:MM'),
    notes: z.string().max(500).optional(),
    /**
     * Encaixe: o atendimento entra fora da grade, podendo sobrepor outro.
     *
     * É a diferença entre "escolher um horário livre" e "espremer alguém que
     * chegou". Só o painel pode pedir isso — o controller confere a sessão —,
     * porque quem sobrepõe assume a consequência de dois clientes no mesmo
     * horário. Vindo da página pública, o campo é ignorado.
     */
    encaixe: z.boolean().optional(),
    /**
     * Produtos que o cliente leva junto. Cada id entra uma vez — quantidade por
     * item não existe nesta tela, e aceitar duplicata aqui cobraria duas vezes
     * sem que o cliente tivesse pedido duas.
     */
    productIds: z
      .array(z.string().uuid())
      .max(MAX_PRODUCTS_PER_BOOKING, `Escolha no máximo ${MAX_PRODUCTS_PER_BOOKING} produtos.`)
      .optional()
      .transform((ids) => (ids ? [...new Set(ids)] : undefined)),
  })
  .superRefine((data, ctx) => {
    // Pelo menos um serviço, venha ele do campo novo ou do legado.
    if (normalizeServiceIds(data).length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'Escolha ao menos um serviço.',
        path: ['serviceIds'],
      });
    }

    if (data.clientId) return;

    // O nome continua obrigatório: sem ele o agendamento não identifica
    // ninguém na agenda. O telefone virou opcional — quem chega no balcão sem
    // deixar contato ainda precisa aparecer no dia do barbeiro.
    if (!data.customerName) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe o cliente (clientId) ou o nome.',
        path: ['clientId'],
      });
    }
  });

export const updateBookingStatusSchema = z.object({
  status: z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']),
  cancellationReason: z.string().max(500).optional()
});

export const bookingFilterSchema = z.object({
  // SEC: `limit` sem teto era varredura de tabela sob demanda — bastava pedir
  // ?limit=1000000 para o servidor montar uma resposta gigante. O painel usa 20;
  // 100 é folga suficiente para qualquer tela.
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  barberId: z.string().uuid().optional(),
  status: z.enum(['pending', 'confirmed', 'completed', 'cancelled', 'no-show']).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  // Vai para um LIKE: sem teto, dava para mandar centenas de KB por consulta.
  search: z.string().max(100).optional(),
  createdAtStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
});

export const bookingIdParamSchema = z.object({
  bookingId: z.string().uuid()
});

/**
 * Checkout manual: como o cliente pagou no balcão e o valor final do serviço.
 */
export const checkoutBodySchema = z.object({
  paymentMethod: z.enum(['CASH', 'PIX', 'CREDIT_CARD', 'DEBIT_CARD', 'OTHER']).optional(),
  amount: z.coerce.number().positive().max(100_000).optional(),
});

export const createPaymentRequestSchema = z.object({
  method: z.enum(['PIX', 'CREDIT_CARD']),
  amount: z.coerce.number().positive().max(100_000),
});

/** Lookup público do cliente pelo telefone (pré-preenche o nome no agendamento). */
export const clientLookupQuerySchema = z.object({
  // `uuid()` não é firula: a coluna é @db.Uuid, então qualquer string fora do
  // formato estourava lá no Postgres e voltava como 500. Validar aqui devolve
  // 400 e tira do atacante uma fonte barata de erro do servidor.
  tenantId: z.string().uuid(),
  // Telefone brasileiro: 10 (fixo) ou 11 (celular) dígitos, só dígitos.
  phone: z.string().regex(/^\d{10,11}$/, 'Telefone deve ter 10 ou 11 dígitos'),
});

// Rota consultada a cada clique no calendário — mesma regra dos demais: id é
// uuid, data é AAAA-MM-DD. Sem isso, lixo na query virava erro do Postgres.
export const availabilityQuerySchema = z.object({
  barberId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar em AAAA-MM-DD'),
  // 'any' é SENTINELA, não lixo: a grade do painel monta os horários de todos os
  // barbeiros antes de qualquer serviço ser escolhido, e nesse caso o serviço é
  // desconhecido (getServiceDuration cai na duração padrão de 30min).
  // Exigir uuid aqui derruba a consulta do painel, o front cai no catch e pinta
  // TODOS os horários como indisponíveis.
  serviceId: z.union([z.literal('any'), z.string().uuid()]).optional(),
  /**
   * Vários serviços no mesmo agendamento: a grade tem que considerar a SOMA das
   * durações, senão oferece um horário que só cabe o primeiro deles.
   *
   * Chega como lista separada por vírgula porque é query string — array em URL
   * varia de formato entre clientes, e a vírgula é inequívoca aqui (uuid não
   * contém vírgula).
   */
  serviceIds: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean))
    .refine(
      (ids) => ids.length <= MAX_SERVICES_PER_BOOKING,
      `No máximo ${MAX_SERVICES_PER_BOOKING} serviços.`,
    )
    .refine(
      (ids) => ids.every((id) => id === 'any' || UUID_RE.test(id)),
      'Serviço inválido.',
    )
    .optional(),
});


/** Query de `GET /bookings/day-grid`. O tenant vem da sessão, nunca da URL. */
export const dayGridQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar em AAAA-MM-DD'),
});
