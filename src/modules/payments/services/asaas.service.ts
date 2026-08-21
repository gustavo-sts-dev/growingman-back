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

export class AsaasService {
  private get baseUrl() {
    return env.ASAAS_ENVIRONMENT === 'sandbox' 
      ? 'https://api-sandbox.asaas.com/v3'
      : 'https://api.asaas.com/v3';
  }

  // O Asaas pertence à plataforma e cobra somente a assinatura do SaaS.
  // Pagamentos de cortes nunca usam credenciais individuais de tenants/barbeiros.
  private getHeaders() {
    const key = env.ASAAS_API_KEY;
    if (!key) {
      throw new AppError('Chave da API do Asaas ausente no contexto deste Tenant.', 500);
    }
    return {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': 'Growingman/1.0',
      'access_token': key,
    };
  }

  /**
   * Cria o cliente da assinatura SaaS na conta master da Growingman.
   *
   * `cpfCnpj` é OBRIGATÓRIO. Antes havia um fallback que sorteava um CPF com
   * dígitos verificadores válidos quando o real não vinha — e um CPF válido
   * sorteado pertence a alguém: vinculava a cobrança ao documento de um terceiro
   * sem relação com ela. Isso fere o princípio de qualidade dos dados (Art. 6º,
   * V da LGPD) e, pior, é dado falso entregue a instituição de pagamento.
   *
   * O onboarding já exige o documento, então o fallback nunca disparava no fluxo
   * real — só serviria para transformar um erro de programação em dado inventado.
   * Sem ele, quem errar recebe a recusa do Asaas, que é a resposta correta.
   */
  async createCustomer(name: string, phone: string, email: string | undefined, cpfCnpj: string): Promise<CustomerResponse> {
    const body: any = { name, cpfCnpj };
    if (phone && !/^0+$/.test(phone.replace(/\D/g, ''))) body.mobilePhone = phone;
    if (email) body.email = email;

    const response = await fetch(`${this.baseUrl}/customers`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error('Asaas Create Customer Error:', data);
      throw new AppError(data.errors?.[0]?.description || 'Erro ao criar cliente no Asaas', 400);
    }

    return data as CustomerResponse;
  }

  // 2. Cria a cobrança PIX da assinatura SaaS na conta master.
  async createPixPayment(
    customerId: string, 
    value: number, 
    dueDate: Date, 
    description: string,
  ): Promise<PaymentResponse> {
    const formattedDueDate = dueDate.toISOString().split('T')[0];

    const body: any = {
      customer: customerId,
      billingType: 'PIX',
      value,
      dueDate: formattedDueDate,
      description,
    };

    const response = await fetch(`${this.baseUrl}/payments`, {
      method: 'POST',
      headers: this.getHeaders(),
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

  // 3. Deleta uma cobrança pendente quando necessário.
  async deletePixPayment(paymentId: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/payments/${paymentId}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();
    if (!response.ok && data.errors?.[0]?.code !== 'invalid_action') {
      console.error('Asaas Delete Payment Error:', data);
      throw new AppError('Erro ao cancelar cobrança Asaas', 400);
    }
  }

  // 4. Validação reversa do webhook (Zero-Trust).
  async getPaymentStatus(paymentId: string): Promise<PaymentResponse> {
    const response = await fetch(`${this.baseUrl}/payments/${paymentId}`, {
      method: 'GET',
      headers: this.getHeaders(),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();
    if (!response.ok) {
      throw new AppError('Transação não encontrada no banco do Asaas', 404);
    }

    return data as PaymentResponse;
  }

  // 5. Obtém o QR Code do PIX gerado.
  async getPixQrCode(paymentId: string): Promise<{ encodedImage: string, payload: string }> {
    const response = await fetch(`${this.baseUrl}/payments/${paymentId}/pixQrCode`, {
      method: 'GET',
      headers: this.getHeaders(),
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
