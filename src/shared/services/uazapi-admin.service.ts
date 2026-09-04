import { env } from '../../config/env';

/**
 * Cliente da API de ADMINISTRAÇÃO de instâncias da uazapi.
 *
 * Separado do `WhatsappService` de propósito: aquele ENVIA mensagem e é chamado
 * no caminho quente (lembrete, PIN); este cria e conecta instância, e só roda no
 * onboarding. Misturar os dois colocaria credencial de servidor (admintoken, que
 * cria e apaga instância de qualquer barbearia) no mesmo objeto que o caminho de
 * envio — bem mais fácil de vazar por engano.
 *
 * As DUAS credenciais, verificadas contra o servidor real:
 *
 *   header `admintoken`  → /instance/init, /instance/all   (nível servidor)
 *   header `token`       → /instance/connect, /instance/status,
 *                          /instance/disconnect, /webhook, /send/*  (nível instância)
 *
 * Usar o header errado devolve 401 com mensagens distintas ("Missing AdminToken
 * Header" vs "Invalid token."), o que é útil para diagnosticar em produção.
 */

/** Mais folgado que o envio: criar instância envolve subir sessão do lado deles. */
const TIMEOUT_MS = 20_000;

/**
 * Endereço do servidor onde ficam as instâncias DAS BARBEARIAS.
 *
 * Cai para UAZAPI_BASE_URL quando não configurado — que é o caso de quem roda
 * tudo num servidor só. Existe como função (e não constante) porque os testes
 * trocam o env entre casos.
 */
export function baseUrlDosTenants(): string {
  const bruto = env.UAZAPI_TENANT_BASE_URL || env.UAZAPI_BASE_URL || '';
  return bruto.replace(/\/+$/, '');
}

export interface InstanciaCriada {
  /** Identificador no servidor uazapi (para /instance/all e suporte). */
  id: string;
  /** Token DA INSTÂNCIA — é o que vai cifrado no Tenant e envia mensagem. */
  token: string;
}

export interface EstadoConexao {
  /** `true` só quando a instância está de fato pareada com um WhatsApp. */
  conectado: boolean;
  /** QR em base64 (data URI ou payload cru), quando aguardando pareamento. */
  qrcode?: string;
  /** Código de pareamento por telefone, alternativa ao QR. */
  paircode?: string;
  /** Número pareado, quando já conectado. */
  numero?: string;
  /** Estado cru do provedor, para log e diagnóstico. */
  estado?: string;
}

export class UazapiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly corpo: unknown,
  ) {
    super(message);
    this.name = 'UazapiError';
  }
}

export class UazapiAdminService {
  private get baseUrl(): string {
    return baseUrlDosTenants();
  }

  /** Está configurado para criar instância? Sem admintoken, o fluxo nem começa. */
  get configurado(): boolean {
    return !!(baseUrlDosTenants() && env.UAZAPI_ADMIN_TOKEN);
  }

  private async chamar<T>(
    caminho: string,
    opcoes: { metodo: 'GET' | 'POST' | 'DELETE'; auth: { admintoken: string } | { token: string }; corpo?: unknown },
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${caminho}`, {
      method: opcoes.metodo,
      headers: { 'Content-Type': 'application/json', ...opcoes.auth },
      body: opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const corpo = await response.json().catch(() => ({}));

    if (!response.ok) {
      // A mensagem do provedor entra no erro: "Missing AdminToken Header" e
      // "Invalid token." distinguem credencial ausente de credencial errada, e
      // sem isso o suporte vira adivinhação.
      const detalhe =
        (corpo as { error?: string; message?: string })?.error ??
        (corpo as { message?: string })?.message ??
        `HTTP ${response.status}`;
      throw new UazapiError(`uazapi ${caminho}: ${detalhe}`, response.status, corpo);
    }

    return corpo as T;
  }

  /**
   * Cria uma instância nova no servidor. Uma por barbearia.
   *
   * `name` é só rótulo no painel da uazapi — usamos o slug do tenant para que um
   * humano olhando a lista de instâncias saiba de quem é cada sessão.
   */
  async criarInstancia(nome: string): Promise<InstanciaCriada> {
    const dados = await this.chamar<Record<string, unknown>>('/instance/init', {
      metodo: 'POST',
      auth: { admintoken: env.UAZAPI_ADMIN_TOKEN || '' },
      corpo: { name: nome },
    });

    // O formato da resposta varia entre versões da uazapi (às vezes o objeto da
    // instância vem aninhado em `instance`). Aceitar os dois evita quebrar num
    // upgrade do servidor deles.
    const instancia = (dados.instance ?? dados) as Record<string, unknown>;
    const token = instancia.token ?? dados.token;
    const id = instancia.id ?? instancia.name ?? dados.id;

    if (typeof token !== 'string' || !token) {
      throw new UazapiError('uazapi /instance/init não devolveu token da instância', 502, dados);
    }

    return { id: typeof id === 'string' && id ? id : nome, token };
  }

  /**
   * Inicia (ou reaproveita) o pareamento e devolve QR/código.
   *
   * `phone` opcional: informado, a uazapi devolve código de pareamento em vez de
   * QR — bem mais fácil no celular do dono da barbearia, que é onde o WhatsApp
   * dele está.
   */
  async conectar(tokenInstancia: string, phone?: string): Promise<EstadoConexao> {
    const dados = await this.chamar<Record<string, unknown>>('/instance/connect', {
      metodo: 'POST',
      auth: { token: tokenInstancia },
      corpo: phone ? { phone } : {},
    });
    return this.lerEstado(dados);
  }

  async status(tokenInstancia: string): Promise<EstadoConexao> {
    const dados = await this.chamar<Record<string, unknown>>('/instance/status', {
      metodo: 'GET',
      auth: { token: tokenInstancia },
    });
    return this.lerEstado(dados);
  }

  /** Desconecta a sessão. A instância continua existindo no servidor. */
  async desconectar(tokenInstancia: string): Promise<void> {
    await this.chamar('/instance/disconnect', {
      metodo: 'POST',
      auth: { token: tokenInstancia },
      corpo: {},
    });
  }

  /**
   * Aponta os eventos da instância para o nosso receptor.
   *
   * Precisa acontecer logo após criar: é por este webhook que descobrimos que a
   * barbearia terminou de parear, sem ficar consultando status em laço.
   */
  async registrarWebhook(tokenInstancia: string, url: string): Promise<void> {
    await this.chamar('/webhook', {
      metodo: 'POST',
      auth: { token: tokenInstancia },
      corpo: {
        enabled: true,
        url,
        // `addUrlEvents: false` é obrigatório: com ele ligado a uazapi anexa
        // `/<evento>` à URL e a requisição não bate na nossa rota. Mesmo motivo
        // documentado em modules/notifications/routes.ts.
        addUrlEvents: false,
        events: ['connection', 'messages'],
      },
    });
  }

  /**
   * Normaliza o estado, que a uazapi espalha em campos diferentes conforme o
   * endpoint e a versão. Mesma estratégia do webhook controller, que já varre
   * `evento`, `evento.instance` e `evento.status`.
   */
  private lerEstado(dados: Record<string, unknown>): EstadoConexao {
    const fontes = [dados, dados.instance, dados.status, dados.data].filter(
      (f): f is Record<string, unknown> => !!f && typeof f === 'object',
    );

    const ler = (chave: string): unknown => {
      for (const fonte of fontes) {
        if (fonte[chave] !== undefined && fonte[chave] !== null) return fonte[chave];
      }
      return undefined;
    };

    const estadoCru = ler('status') ?? ler('state') ?? ler('connectionStatus');
    const estado = typeof estadoCru === 'string' ? estadoCru : undefined;

    const texto = (chave: string): string | undefined => {
      const v = ler(chave);
      return typeof v === 'string' && v ? v : undefined;
    };

    return {
      // A uazapi usa 'connected' em algumas versões e 'open' em outras.
      conectado:
        ler('connected') === true ||
        estado?.toLowerCase() === 'connected' ||
        estado?.toLowerCase() === 'open',
      qrcode: texto('qrcode') ?? texto('qrCode') ?? texto('qr'),
      paircode: texto('paircode') ?? texto('pairCode'),
      numero: texto('owner') ?? texto('number') ?? texto('phone'),
      estado,
    };
  }
}

export const uazapiAdminService = new UazapiAdminService();
