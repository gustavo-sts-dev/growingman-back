import { describe, it, expect } from 'vitest';
import {
  clientLookupQuerySchema,
  createBookingSchema,
  bookingFilterSchema,
  availabilityQuerySchema,
} from './booking.schema';

const TENANT = '11111111-1111-4111-8111-111111111111';
const BARBEIRO = '22222222-2222-4222-8222-222222222222';
const SERVICO = '33333333-3333-4333-8333-333333333333';

/**
 * `GET /bookings/client-lookup` é público e devolve o NOME de quem tem aquele
 * telefone. Validar a entrada aqui é parte da defesa: corta lixo antes do banco
 * e impede que uma entrada malformada vire 500 (erro do servidor de graça para
 * quem estiver sondando).
 */
describe('clientLookupQuerySchema', () => {
  it('aceita o que o frontend realmente envia (celular, só dígitos)', () => {
    const parsed = clientLookupQuerySchema.safeParse({ tenantId: TENANT, phone: '11987654321' });
    expect(parsed.success).toBe(true);
  });

  it('aceita telefone fixo de 10 dígitos', () => {
    expect(
      clientLookupQuerySchema.safeParse({ tenantId: TENANT, phone: '1133334444' }).success,
    ).toBe(true);
  });

  it.each([
    ['não é uuid', 'barbearia-do-ze'],
    ['tentativa de SQL', "' OR 1=1--"],
    ['vazio', ''],
  ])('rejeita tenantId que %s — a coluna é @db.Uuid e estouraria em 500', (_caso, tenantId) => {
    expect(clientLookupQuerySchema.safeParse({ tenantId, phone: '11987654321' }).success).toBe(
      false,
    );
  });

  it.each([
    ['formatado com máscara', '(11) 98765-4321'],
    ['curto demais', '119876'],
    ['longo demais', '119876543210'],
    ['com letras', '11987654abc'],
  ])('rejeita telefone %s', (_caso, phone) => {
    expect(clientLookupQuerySchema.safeParse({ tenantId: TENANT, phone }).success).toBe(false);
  });

  it('descarta campos extras — nada de mass assignment pela query', () => {
    const parsed = clientLookupQuerySchema.safeParse({
      tenantId: TENANT,
      phone: '11987654321',
      role: 'SUPERADMIN',
    });

    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data).toEqual({ tenantId: TENANT, phone: '11987654321' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /bookings é a rota pública mais exposta do sistema. Todo id ali é uma
// coluna @db.Uuid: sem validar o formato, string qualquer descia até o Postgres
// e o erro voltava como 500 — erro de servidor sob demanda para quem quisesse.
// ─────────────────────────────────────────────────────────────────────────────
describe('createBookingSchema — rota pública de agendamento', () => {
  const valido = {
    tenantId: TENANT,
    customerName: 'Gustavo Silva',
    customerPhone: '11987654321',
    barberId: BARBEIRO,
    serviceId: SERVICO,
    date: '2026-09-01',
    time: '10:00',
  };

  it('aceita um agendamento legítimo da página pública', () => {
    expect(createBookingSchema.safeParse(valido).success).toBe(true);
  });

  it.each(['tenantId', 'clientId', 'barberId', 'serviceId'])(
    '%s fora do formato uuid vira 400, não 500',
    (campo) => {
      expect(createBookingSchema.safeParse({ ...valido, [campo]: 'nao-e-uuid' }).success).toBe(
        false,
      );
    },
  );

  it.each([
    ['formato brasileiro', '01/09/2026'],
    ['texto', 'amanhã'],
    ['vazio', ''],
  ])('recusa data em %s', (_caso, date) => {
    // parseBrazilianDateTime monta `${date}T${time}...`. Data inválida virava
    // Invalid Date, passava batido pela checagem de passado (NaN compara false)
    // e só estourava no Prisma.
    expect(createBookingSchema.safeParse({ ...valido, date }).success).toBe(false);
  });

  it('recusa nome e telefone acima do que a coluna aceita', () => {
    expect(
      createBookingSchema.safeParse({ ...valido, customerName: 'a'.repeat(256) }).success,
    ).toBe(false);
    expect(
      createBookingSchema.safeParse({ ...valido, customerPhone: '1'.repeat(21) }).success,
    ).toBe(false);
  });

  it('descarta campos extras — preço e status não vêm do cliente', () => {
    const parsed = createBookingSchema.parse({ ...valido, price: 0, status: 'completed' });
    expect(parsed).not.toHaveProperty('price');
    expect(parsed).not.toHaveProperty('status');
  });
});

describe('bookingFilterSchema — paginação não pode virar varredura', () => {
  it('limita quantos registros o cliente pode pedir de uma vez', () => {
    // Sem teto, ?limit=1000000 mandava o servidor montar a tabela inteira.
    expect(bookingFilterSchema.safeParse({ limit: 100 }).success).toBe(true);
    expect(bookingFilterSchema.safeParse({ limit: 101 }).success).toBe(false);
    expect(bookingFilterSchema.safeParse({ limit: 1000000 }).success).toBe(false);
  });

  it('recusa página zero ou negativa', () => {
    expect(bookingFilterSchema.safeParse({ page: 0 }).success).toBe(false);
    expect(bookingFilterSchema.safeParse({ page: -5 }).success).toBe(false);
  });

  it('mantém os padrões quando nada é enviado', () => {
    const parsed = bookingFilterSchema.parse({});
    expect(parsed.page).toBe(1);
    expect(parsed.limit).toBe(20);
  });

  it('limita o texto de busca que vai para o LIKE', () => {
    expect(bookingFilterSchema.safeParse({ search: 'a'.repeat(101) }).success).toBe(false);
  });
});

describe('availabilityQuerySchema — consultada a cada clique no calendário', () => {
  it('aceita a consulta que o frontend faz', () => {
    expect(
      availabilityQuerySchema.safeParse({
        barberId: BARBEIRO,
        serviceId: SERVICO,
        date: '2026-09-01',
      }).success,
    ).toBe(true);
  });

  it('recusa id fora do formato uuid', () => {
    expect(
      availabilityQuerySchema.safeParse({ barberId: 'x', serviceId: SERVICO, date: '2026-09-01' })
        .success,
    ).toBe(false);
  });

  // REGRESSÃO: apertar serviceId para uuid derrubou a grade do painel, que monta
  // os horários de todos os barbeiros ANTES de qualquer serviço ser escolhido e
  // por isso manda a sentinela 'any'. A consulta virava 400, o front caía no
  // catch e pintava todos os horários como "Indisponível".
  it("aceita a sentinela 'any' que o painel manda como serviço", () => {
    expect(
      availabilityQuerySchema.safeParse({
        barberId: BARBEIRO,
        serviceId: 'any',
        date: '2026-09-01',
      }).success,
    ).toBe(true);
  });

  it("'any' é a ÚNICA sentinela aceita — o resto continua tendo que ser uuid", () => {
    for (const invalido of ['all', 'todos', '', 'qualquer']) {
      expect(
        availabilityQuerySchema.safeParse({
          barberId: BARBEIRO,
          serviceId: invalido,
          date: '2026-09-01',
        }).success,
      ).toBe(false);
    }
  });
});
