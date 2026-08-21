import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FinanceService } from './finance.service';
import { AppError } from '../../../shared/errors/AppError';

const TENANT_ID = 'tenant-1';
const TX_ID = 'tx-1';

/**
 * Exclusão de lançamento. O service recebe o repositório por injeção, então o
 * teste usa um dublê e foca só na REGRA — que é onde mora o risco.
 */
function serviceCom(transacao: unknown) {
  const repo = {
    findTransactionForDeletion: vi.fn().mockResolvedValue(transacao),
    deleteTransaction: vi.fn().mockResolvedValue(undefined),
  };
  return { service: new FinanceService(repo as any), repo };
}

describe('FinanceService.deleteTransaction', () => {
  beforeEach(() => vi.clearAllMocks());

  it('apaga lançamento comum de caixa aberto', () => {
    const { service, repo } = serviceCom({
      id: TX_ID,
      type: 'INCOME',
      cashRegisterStatus: 'OPEN',
    });

    return service.deleteTransaction(TENANT_ID, TX_ID).then((r) => {
      expect(r).toEqual({ deleted: true });
      expect(repo.deleteTransaction).toHaveBeenCalledWith(TX_ID, TENANT_ID);
    });
  });

  it('apaga lançamento órfão, sem caixa vinculado', async () => {
    // É o caso das receitas antigas: existem, incomodam, e não tinham como sair.
    const { service, repo } = serviceCom({
      id: TX_ID,
      type: 'INCOME',
      cashRegisterStatus: null,
    });

    await service.deleteTransaction(TENANT_ID, TX_ID);

    expect(repo.deleteTransaction).toHaveBeenCalled();
  });

  it('RECUSA lançamento de caixa já fechado', async () => {
    // O fechamento gravou um saldo conferido contra a gaveta; apagar depois faz
    // o histórico deixar de bater com ele e ninguém mais audita aquele dia.
    const { service, repo } = serviceCom({
      id: TX_ID,
      type: 'INCOME',
      cashRegisterStatus: 'CLOSED',
    });

    await expect(service.deleteTransaction(TENANT_ID, TX_ID)).rejects.toBeInstanceOf(AppError);
    expect(repo.deleteTransaction).not.toHaveBeenCalled();
  });

  it('RECUSA pagamento de comissão', async () => {
    // Ele já deu baixa no ledger. Apagar só a transação deixaria comissões
    // marcadas como pagas sem pagamento nenhum — o barbeiro perde sem rastro.
    const { service, repo } = serviceCom({
      id: TX_ID,
      type: 'COMMISSION_PAYMENT',
      cashRegisterStatus: 'OPEN',
    });

    await expect(service.deleteTransaction(TENANT_ID, TX_ID)).rejects.toBeInstanceOf(AppError);
    expect(repo.deleteTransaction).not.toHaveBeenCalled();
  });

  it('lançamento de outra barbearia é 404, não exclusão', async () => {
    // O repositório filtra por tenant_id, então some da busca — e o service
    // trata como inexistente em vez de vazar que existe em outro tenant.
    const { service, repo } = serviceCom(null);

    await expect(service.deleteTransaction(TENANT_ID, TX_ID)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(repo.deleteTransaction).not.toHaveBeenCalled();
  });
});
