import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Guarda de exposição de dados do repositório de agendamentos.
 *
 * Este teste lê o CÓDIGO, e não o comportamento, de propósito: o defeito que ele
 * previne nasce de uma linha inocente (`client: true`), não de uma chamada errada.
 * Um include booleano devolve toda a linha de `User` — `password_hash` incluso — e
 * nenhum teste de comportamento pega isso, porque a resposta continua "correta":
 * só vem com campos demais.
 */
describe('BOOKING_FULL_INCLUDE — superfície de dados', () => {
  // Comentários fora: eles CITAM `client: true` para explicar o defeito, e o
  // teste passaria a acusar a própria documentação.
  const fonte = readFileSync(join(__dirname, 'booking.repository.ts'), 'utf-8')
    .split(/\r?\n/)
    .filter((linha) => !/^\s*(\/\/|\*|\/\*)/.test(linha))
    .join('\n');

  it('NÃO usa include booleano em client nem em user', () => {
    // `client: true` devolvia o hash de senha de todo cliente para o painel;
    // `user: true`, o do barbeiro.
    expect(fonte).not.toMatch(/client:\s*true/);
    expect(fonte).not.toMatch(/user:\s*true/);
  });

  it('o select do cliente não inclui campos sensíveis', () => {
    const inicio = fonte.indexOf('CLIENT_PUBLIC_SELECT = {');
    expect(inicio).toBeGreaterThan(-1);

    const bloco = fonte.slice(inicio, fonte.indexOf('} as const;', inicio));

    expect(bloco).not.toContain('password_hash');
    expect(bloco).not.toContain('lgpd_');
    // E ainda entrega o que a agenda precisa.
    expect(bloco).toContain('name');
    expect(bloco).toContain('phone');
  });
});
