import { randomUUID } from "node:crypto";
import { env } from "../../../config/env";
import { AppError } from "../../../shared/errors/AppError";

// Timeout (ms) das chamadas HTTP ao Mercado Pago. Sem isso, um endpoint lento do
// gateway penduraria a request indefinidamente (e, no webhook, a conexão fica
// presa segurando um worker). AbortSignal.timeout aborta o fetch e cai no catch.
const MP_HTTP_TIMEOUT_MS = 10_000;

/**
 * Serviço de pagamento PIX via Mercado Pago (pagamento do CLIENTE / o corte).
 *
 * IMPORTANTE:
 * - Usa as credenciais do DONO da barbearia (access token do Tenant), NÃO a conta master.
 *   O Asaas fica reservado para a assinatura SaaS; o MP é o gateway do cliente.
 * - Segue o mesmo padrão do asaas.service: chama a API REST via `fetch` (sem o SDK
 *   `mercadopago`), monta os headers com o token do tenant e trata erros com AppError.
 *
 * TODO(conferir com credencial real): endpoints e nomes de campos abaixo foram
 * derivados dos docs oficiais do Mercado Pago (v1). Confirmar com um token de teste:
 *   - POST {base}/v1/payments            → cria pagamento (payment_method_id: 'pix')
 *   - GET  {base}/v1/payments/{id}        → consulta status
 *   - QR:  point_of_interaction.transaction_data.{qr_code_base64, qr_code}
 *   - status possíveis: pending, approved, authorized, in_process, in_mediation,
 *     rejected, cancelled, refunded, charged_back
 */

/** Retorno do QR no MESMO formato que o front já espera do Asaas (não muda o BookingFlow). */
export interface PixQrResult {
  /** base64 da imagem do QR (MP: point_of_interaction.transaction_data.qr_code_base64) */
  encodedImage: string;
  /** copia-e-cola do PIX (MP: point_of_interaction.transaction_data.qr_code) */
  payload: string;
  /** id da transação no Mercado Pago */
  transactionId: string;
}

/** Status normalizado do pagamento (para o webhook zero-trust do A6). */
export type NormalizedPaymentStatus =
  | "PENDING"
  | "APPROVED"
  | "FAILED"
  | "REFUNDED";

export interface CreatePixPaymentParams {
  /** access token do Mercado Pago do TENANT (dono da barbearia). */
  accessToken: string;
  /** valor da cobrança (em reais, ex.: 50.00). */
  value: number;
  /** descrição que aparece para o pagador. */
  description: string;
  /** e-mail do pagador (o MP exige um payer). Opcional; usa um placeholder se ausente. */
  payerEmail?: string;
  /** identificador externo (ex.: booking id) para conciliação. */
  externalReference?: string;
}

export interface CheckoutPreferenceResult {
  preferenceId: string;
  checkoutUrl: string;
}

// Mapa dos status crus do MP → status normalizado do nosso domínio.
// TODO(conferir): validar a lista completa de status do MP com credencial real.
const MP_STATUS_MAP: Record<string, NormalizedPaymentStatus> = {
  pending: "PENDING",
  in_process: "PENDING",
  in_mediation: "PENDING",
  authorized: "PENDING",
  approved: "APPROVED",
  refunded: "REFUNDED",
  charged_back: "REFUNDED",
  rejected: "FAILED",
  cancelled: "FAILED",
};

function normalizeStatus(mpStatus: string): NormalizedPaymentStatus {
  return MP_STATUS_MAP[mpStatus] ?? "PENDING";
}

export class MercadoPagoService {
  private get baseUrl() {
    return env.MERCADO_PAGO_BASE_URL;
  }

  // Auth com o access token do TENANT (dono). Sem token → erro de contexto (500).
  private getHeaders(
    accessToken?: string,
    idempotencyKey?: string,
  ): Record<string, string> {
    if (!accessToken) {
      throw new AppError(
        "Access token do Mercado Pago ausente no contexto deste Tenant.",
        500,
      );
    }
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    };
    // O MP recomenda X-Idempotency-Key em POST /v1/payments para evitar cobranças duplicadas.
    if (idempotencyKey) {
      headers["X-Idempotency-Key"] = idempotencyKey;
    }
    return headers;
  }

  /**
   * Cria um pagamento PIX no Mercado Pago usando o token do tenant.
   * Retorna o QR no formato que o front já consome do Asaas ({ encodedImage, payload })
   * + o id da transação MP.
   */
  async createPixPayment(params: CreatePixPaymentParams): Promise<PixQrResult> {
    const { accessToken, value, description, payerEmail, externalReference } =
      params;

    // TODO(conferir): payload de criação de pagamento PIX do MP (v1/payments).
    const body: Record<string, unknown> = {
      transaction_amount: value,
      description,
      payment_method_id: "pix",
      payer: {
        // O MP exige um payer com e-mail. Placeholder quando o cliente não informou.
        email: payerEmail || "no-reply@growingmanstyle.app",
      },
    };
    if (externalReference) {
      body.external_reference = externalReference;
    }

    const response = await fetch(`${this.baseUrl}/v1/payments`, {
      method: "POST",
      headers: this.getHeaders(accessToken, randomUUID()),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(MP_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("MercadoPago Create Payment Error:", data);
      throw new AppError(
        data?.message || "Erro ao gerar cobrança PIX no Mercado Pago",
        400,
      );
    }

    // Mapeia o retorno do MP para o formato do front (mesmo do Asaas).
    const txData = data?.point_of_interaction?.transaction_data;
    if (!txData?.qr_code_base64 || !txData?.qr_code) {
      console.error(
        "MercadoPago Create Payment: QR ausente na resposta:",
        data,
      );
      throw new AppError("Mercado Pago não retornou o QR Code do PIX", 502);
    }

    return {
      encodedImage: txData.qr_code_base64,
      payload: txData.qr_code,
      transactionId: String(data.id),
    };
  }

  /**
   * Cria um Checkout Pro restrito a cartão de crédito. O cliente abre o link em
   * ambiente hospedado pelo Mercado Pago; dados do cartão nunca passam pelo app.
   */
  async createCreditCheckoutPreference(params: CreatePixPaymentParams & { notificationUrl: string }): Promise<CheckoutPreferenceResult> {
    const response = await fetch(`${this.baseUrl}/checkout/preferences`, {
      method: 'POST',
      headers: this.getHeaders(params.accessToken, randomUUID()),
      body: JSON.stringify({
        items: [{
          id: params.externalReference || 'service',
          title: params.description,
          quantity: 1,
          currency_id: 'BRL',
          unit_price: params.value,
        }],
        payer: { email: params.payerEmail || 'no-reply@growingmanstyle.app' },
        external_reference: params.externalReference,
        notification_url: params.notificationUrl,
        payment_methods: {
          excluded_payment_types: [
            { id: 'ticket' },
            { id: 'bank_transfer' },
            { id: 'debit_card' },
            { id: 'prepaid_card' },
            { id: 'atm' },
          ],
        },
      }),
      signal: AbortSignal.timeout(MP_HTTP_TIMEOUT_MS),
    });
    const data = await response.json();
    if (!response.ok || !data?.id || !data?.init_point) {
      console.error('MercadoPago Create Preference Error:', data);
      throw new AppError(data?.message || 'Erro ao gerar link de pagamento no Mercado Pago', 400);
    }
    return { preferenceId: String(data.id), checkoutUrl: String(data.init_point) };
  }

  /**
   * Consulta o status real do pagamento no MP (para o webhook zero-trust do A6).
   * Retorna o status normalizado + o id e o status cru para depuração.
   */
  async getPaymentStatus(
    paymentId: string,
    accessToken: string,
  ): Promise<{
    id: string;
    status: NormalizedPaymentStatus;
    rawStatus: string;
  }> {
    const response = await fetch(`${this.baseUrl}/v1/payments/${paymentId}`, {
      method: "GET",
      headers: this.getHeaders(accessToken),
      signal: AbortSignal.timeout(MP_HTTP_TIMEOUT_MS),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("MercadoPago Get Payment Error:", data);
      throw new AppError(
        data?.message || "Transação não encontrada no Mercado Pago",
        404,
      );
    }

    const rawStatus = String(data.status ?? "");
    return {
      id: String(data.id),
      status: normalizeStatus(rawStatus),
      rawStatus,
    };
  }
}

export const mercadoPagoService = new MercadoPagoService();
