import { env } from '../../../config/env';
import { AppError } from '../../../shared/errors/AppError';

// Timeout (ms) das chamadas HTTP ao Asaas. Evita request pendurada quando o
// gateway está lento/indisponível (AbortSignal.timeout aborta e cai no catch).
const ASAAS_HTTP_TIMEOUT_MS = 10_000;

interface CustomerResponse {
  id: string;
  name: string;
  cpfCnpj: string;
  email?: string;
}

interface PaymentResponse {
  id: string;
  invoiceUrl: string;
  value: number;
  netValue: number;
  status: string;
}

/**
 * @internal Gera um CPF sintaticamente válido APENAS para o ambiente de
 * SANDBOX/testes do Asaas (que exige um CPF no cadastro de customer mas não o
 * valida contra a Receita). NUNCA usar em produção nem para qualquer finalidade
 * real — é um dado fictício. Math.random é aceitável aqui: não há requisito de
 * imprevisibilidade criptográfica para um dado de teste descartável.
 */
function generateRandomCpf(): string {
  const random = () => Math.floor(Math.random() * 9);
  const n = Array.from({ length: 9 }, random);
  
  let d1 = n.reduce((total, number, index) => total + number * (10 - index), 0);
  d1 = 11 - (d1 % 11);
  if (d1 >= 10) d1 = 0;
  
  let d2 = d1 * 2 + n.reduce((total, number, index) => total + number * (11 - index), 0);
  d2 = 11 - (d2 % 11);
  if (d2 >= 10) d2 = 0;
  
  return [...n, d1, d2].join('');
}

export class AsaasService {
  private get baseUrl() {
    return env.ASAAS_ENVIRONMENT === 'sandbox' 
      ? 'https://sandbox.asaas.com/api/v3' 
      : 'https://api.asaas.com/v3';
  }

  // Refatorado para o modelo Multi-tenant (White-Label)
  // Recebe a chave da barbearia. Se não houver, usa a master key (apenas para debug ou conta principal).
  private getHeaders(tenantApiKey?: string) {
    const key = tenantApiKey || env.ASAAS_API_KEY;
    if (!key) {
      throw new AppError('Chave da API do Asaas ausente no contexto deste Tenant.', 500);
    }
    return {
      'Content-Type': 'application/json',
      'access_token': key,
    };
  }

  // 1. Cria Subconta White-Label (Novo fluxo da Sprint 2)
  async createTenantSubaccount(name: string, cpfCnpj: string, email: string): Promise<{ apiKey: string, walletId: string }> {
    const response = await fetch(`${this.baseUrl}/accounts`, {
      method: 'POST',
      headers: this.getHeaders(), // Cria a partir da conta Master
      body: JSON.stringify({
        name,
        email,
        cpfCnpj,
        // Configurações fiscais padrão para subcontas
        companyType: 'MEI',
      }),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Asaas Create Subaccount Error:', data);
      throw new AppError(data.errors?.[0]?.description || 'Erro ao criar subconta no Asaas', 400);
    }

    return {
      apiKey: data.apiKey,
      walletId: data.walletId
    };
  }

  // 2. Cria o cliente no Asaas (usando a subconta do Tenant)
  async createCustomer(name: string, phone: string, email?: string, cpfCnpj?: string, tenantApiKey?: string): Promise<CustomerResponse> {
    const body: any = { name, mobilePhone: phone };
    if (email) body.email = email;
    body.cpfCnpj = cpfCnpj || generateRandomCpf();

    const response = await fetch(`${this.baseUrl}/customers`, {
      method: 'POST',
      headers: this.getHeaders(tenantApiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Asaas Create Customer Error:', data);
      throw new AppError(data.errors?.[0]?.description || 'Erro ao criar cliente na subconta Asaas', 400);
    }

    return data as CustomerResponse;
  }

  // 3. Cria a cobrança PIX com SPLIT PAYMENT opcional
  async createPixPayment(
    customerId: string, 
    value: number, 
    dueDate: Date, 
    description: string, 
    tenantApiKey?: string,
    splitOptions?: { barberWalletId: string, barberCommissionValue: number }
  ): Promise<PaymentResponse> {
    const formattedDueDate = dueDate.toISOString().split('T')[0];

    const body: any = {
      customer: customerId,
      billingType: 'PIX',
      value,
      dueDate: formattedDueDate,
      description,
    };

    // A mágica do Split Payment ocorre aqui
    if (splitOptions && splitOptions.barberWalletId) {
      body.split = [
        {
          walletId: splitOptions.barberWalletId,
          fixedValue: splitOptions.barberCommissionValue,
        }
      ];
    }

    const response = await fetch(`${this.baseUrl}/payments`, {
      method: 'POST',
      headers: this.getHeaders(tenantApiKey),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Asaas Create Payment Error:', data);
      throw new AppError(data.errors?.[0]?.description || 'Erro ao gerar cobrança no Asaas', 400);
    }

    return data as PaymentResponse;
  }

  // 4. Deleta a cobrança se o carrinho expirar (Usado pelo Worker do BullMQ)
  async deletePixPayment(paymentId: string, tenantApiKey: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/payments/${paymentId}`, {
      method: 'DELETE',
      headers: this.getHeaders(tenantApiKey),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();
    if (!response.ok && data.errors?.[0]?.code !== 'invalid_action') {
      console.error('Asaas Delete Payment Error:', data);
      throw new AppError('Erro ao cancelar cobrança Asaas', 400);
    }
  }

  // 5. Validação Reversa do Webhook (Zero-Trust)
  async getPaymentStatus(paymentId: string, tenantApiKey?: string): Promise<PaymentResponse> {
    const response = await fetch(`${this.baseUrl}/payments/${paymentId}`, {
      method: 'GET',
      headers: this.getHeaders(tenantApiKey),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new AppError('Transação não encontrada no banco do Asaas', 404);
    }

    return data as PaymentResponse;
  }

  // 6. Obtém o QR Code do PIX gerado
  async getPixQrCode(paymentId: string, tenantApiKey?: string): Promise<{ encodedImage: string, payload: string }> {
    const response = await fetch(`${this.baseUrl}/payments/${paymentId}/pixQrCode`, {
      method: 'GET',
      headers: this.getHeaders(tenantApiKey),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Asaas Get QR Code Error:', data);
      throw new AppError(data.errors?.[0]?.description || 'Erro ao gerar QR Code PIX', 400);
    }

    return data;
  }
}

export const asaasService = new AsaasService();
