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

interface SubscriptionResponse {
  id: string;
  customer: string;
  value: number;
  cycle: string;
  status: string;
  nextDueDate: string;
}

/**
 * O Asaas espera AAAA-MM-DD. `toISOString()` devolve UTC, então às 21h no
 * Brasil o vencimento saltaria para o dia seguinte — a cobrança venceria um dia
 * antes do combinado.
 */
function toAsaasDate(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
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

  /**
   * Cria a ASSINATURA recorrente da barbearia.
   *
   * A partir daqui o Asaas gera as cobranças mensais sozinho — não existe cron
   * de faturamento do nosso lado. O que precisamos fazer é reagir aos webhooks
   * de cobrança (o Asaas não emite webhook de assinatura, só de cobrança).
   *
   * `nextDueDate` é só a PRIMEIRA cobrança; as seguintes saem do `cycle`.
   */
  async createSubscription(params: {
    customerId: string;
    value: number;
    nextDueDate: Date;
    description: string;
  }): Promise<SubscriptionResponse> {
    const body = {
      customer: params.customerId,
      billingType: 'PIX',
      cycle: 'MONTHLY',
      value: params.value,
      nextDueDate: toAsaasDate(params.nextDueDate),
      description: params.description,
    };

    const response = await fetch(`${this.baseUrl}/subscriptions`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();
    if (!response.ok) {
      console.error('Asaas Create Subscription Error:', data);
      throw new AppError(
        data.errors?.[0]?.description || 'Erro ao criar assinatura no Asaas',
        400,
      );
    }

    return data as SubscriptionResponse;
  }

  /**
   * Atualiza o VALOR da assinatura.
   *
   * A mensalidade não é fixa: varia com o número de profissionais ativos e, a
   * partir do programa de indicação, com os descontos vigentes. Sem esta
   * chamada, a barbearia cresce ou ganha desconto e continua sendo cobrada pelo
   * valor antigo — em silêncio, porque nada no sistema compara os dois.
   *
   * `updatePendingPayments` corrige também a cobrança já emitida e não paga;
   * sem isso o mês corrente sairia pelo valor velho.
   */
  async updateSubscriptionValue(
    subscriptionId: string,
    value: number,
  ): Promise<SubscriptionResponse> {
    const response = await fetch(`${this.baseUrl}/subscriptions/${subscriptionId}`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: JSON.stringify({ value, updatePendingPayments: true }),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();
    if (!response.ok) {
      console.error('Asaas Update Subscription Error:', data);
      throw new AppError(
        data.errors?.[0]?.description || 'Erro ao atualizar assinatura no Asaas',
        400,
      );
    }

    return data as SubscriptionResponse;
  }

  /**
   * Cobranças já geradas por uma assinatura.
   *
   * Criar a assinatura já emite a primeira cobrança, mas a resposta de
   * `/subscriptions` não traz o `invoiceUrl` nem o id dela — e é exatamente isso
   * que a tela de cadastro precisa para mostrar o PIX. Só esta consulta devolve.
   */
  async listSubscriptionPayments(subscriptionId: string): Promise<PaymentResponse[]> {
    const response = await fetch(
      `${this.baseUrl}/subscriptions/${subscriptionId}/payments`,
      {
        method: 'GET',
        headers: this.getHeaders(),
        signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
      },
    );

    const data = await response.json();
    if (!response.ok) {
      console.error('Asaas List Subscription Payments Error:', data);
      throw new AppError('Erro ao consultar cobranças da assinatura', 400);
    }

    return (data.data ?? []) as PaymentResponse[];
  }

  /**
   * Cancela a assinatura no Asaas.
   *
   * Usado no rollback do cadastro: se a gravação local falhar depois da
   * assinatura criada, ficaria uma cobrança mensal recorrente para uma barbearia
   * que não existe — pior que a fatura avulsa órfã de antes, porque se repete.
   */
  async deleteSubscription(subscriptionId: string): Promise<void> {
    const response = await fetch(`${this.baseUrl}/subscriptions/${subscriptionId}`, {
      method: 'DELETE',
      headers: this.getHeaders(),
      signal: AbortSignal.timeout(ASAAS_HTTP_TIMEOUT_MS),
    });

    if (!response.ok) {
      const data = await response.json().catch(() => null);
      console.error('Asaas Delete Subscription Error:', data);
      throw new AppError('Erro ao cancelar assinatura no Asaas', 400);
    }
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
