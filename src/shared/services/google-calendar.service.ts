// Pacote com escopo em vez do barril `googleapis`: aquele exporta TODAS as APIs
// do Google (195 MB de tipos) e estourava a memória do tsc no build do Render.
import { calendar as calendarApi, auth } from '@googleapis/calendar';
import { AppError } from '../errors/AppError';

type OAuth2Client = InstanceType<typeof auth.OAuth2>;

interface ICalendarEvent {
  summary: string;
  description?: string;
  startDateTime: Date;
  endDateTime: Date;
  attendees?: string[];
}

export class GoogleCalendarService {
  private oauth2Client: OAuth2Client;

  constructor() {
    this.oauth2Client = new auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI
    );
  }

  /**
   * Gera URL de autorização OAuth para o barbeiro conectar sua conta Google
   */
  getAuthUrl(state?: string): string {
    const scopes = [
      'https://www.googleapis.com/auth/calendar',
      'https://www.googleapis.com/auth/calendar.events'
    ];

    const options: any = {
      access_type: 'offline',
      scope: scopes,
      prompt: 'consent' // Força refresh token
    };

    if (state) {
      options.state = state;
    }

    return this.oauth2Client.generateAuthUrl(options);
  }

  /**
   * Troca o código de autorização por tokens de acesso
   */
  async getTokensFromCode(code: string): Promise<{
    accessToken: string;
    refreshToken: string;
  }> {
    try {
      const { tokens } = await this.oauth2Client.getToken(code);

      if (!tokens.access_token || !tokens.refresh_token) {
        throw new AppError('Failed to obtain tokens from Google', 500);
      }

      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token
      };
    } catch (error) {
      throw new AppError('Failed to authenticate with Google', 500);
    }
  }

  /**
   * Atualiza o access token usando o refresh token
   */
  private async _refreshAccessToken(refreshToken: string): Promise<string> {
    try {
      this.oauth2Client.setCredentials({
        refresh_token: refreshToken
      });

      const { credentials } = await this.oauth2Client.refreshAccessToken();

      if (!credentials.access_token) {
        throw new AppError('Failed to refresh access token', 500);
      }

      return credentials.access_token;
    } catch (error) {
      throw new AppError('Failed to refresh Google Calendar access', 500);
    }
  }

  /**
   * Configura as credenciais do OAuth2Client
   */
  private _setCredentials(accessToken: string, refreshToken: string): void {
    this.oauth2Client.setCredentials({
      access_token: accessToken,
      refresh_token: refreshToken
    });
  }

  /**
   * Formata data para string ISO local (YYYY-MM-DDTHH:mm:ss)
   * Isso garante que o Google Calendar interprete a hora "visual" dentro do timezone especificado
   */
  private _formatDateToGoogle(date: Date): string {
    const pad = (n: number) => n.toString().padStart(2, '0');
    const YYYY = date.getFullYear();
    const MM = pad(date.getMonth() + 1);
    const DD = pad(date.getDate());
    const HH = pad(date.getHours());
    const mm = pad(date.getMinutes());
    const ss = pad(date.getSeconds());

    return `${YYYY}-${MM}-${DD}T${HH}:${mm}:${ss}`;
  }

  /**
   * Cria um evento no Google Calendar do barbeiro
   */
  async createEvent(
    accessToken: string,
    refreshToken: string,
    calendarId: string,
    eventData: ICalendarEvent
  ): Promise<string | null> {
    try {
      // Configura as credenciais
      this._setCredentials(accessToken, refreshToken);

      const calendar = calendarApi({ version: 'v3', auth: this.oauth2Client } as any);

      const event = {
        summary: eventData.summary,
        description: eventData.description,
        start: {
          dateTime: this._formatDateToGoogle(eventData.startDateTime),
          timeZone: 'America/Sao_Paulo'
        },
        end: {
          dateTime: this._formatDateToGoogle(eventData.endDateTime),
          timeZone: 'America/Sao_Paulo'
        },
        attendees: eventData.attendees?.map(email => ({ email })),
        reminders: {
          useDefault: false,
          overrides: [
            { method: 'popup', minutes: 60 }, // 1 hora antes
            { method: 'popup', minutes: 15 }  // 15 minutos antes
          ]
        }
      };

      const response = await calendar.events.insert({
        calendarId: calendarId || 'primary',
        requestBody: event,
        sendUpdates: 'all' // Envia notificações para participantes
      });

      return (response.data as any).id || null;
    } catch (error: any) {
      // Se o erro for de autenticação, tenta renovar o token
      if (error.code === 401 || error.message?.includes('invalid_grant')) {
        try {
          const newAccessToken = await this._refreshAccessToken(refreshToken);
          this._setCredentials(newAccessToken, refreshToken);

          // Tenta criar o evento novamente com o novo token
          return await this.createEvent(newAccessToken, refreshToken, calendarId, eventData);
        } catch (refreshError) {
          console.log('Google Calendar authentication expired. Please reconnect.', 401);
        }
      }

      // Não lança erro para não quebrar o fluxo de agendamento
      return null;
    }
  }

  /**
   * Atualiza um evento existente no Google Calendar
   */
  async updateEvent(
    accessToken: string,
    refreshToken: string,
    calendarId: string,
    eventId: string,
    eventData: Partial<ICalendarEvent>
  ): Promise<boolean> {
    try {
      this._setCredentials(accessToken, refreshToken);

      const calendar = calendarApi({ version: 'v3', auth: this.oauth2Client } as any);

      const event: any = {};

      if (eventData.summary) event.summary = eventData.summary;
      if (eventData.description) event.description = eventData.description;
      if (eventData.startDateTime) {
        event.start = {
          dateTime: this._formatDateToGoogle(eventData.startDateTime),
          timeZone: 'America/Sao_Paulo'
        };
      }
      if (eventData.endDateTime) {
        event.end = {
          dateTime: this._formatDateToGoogle(eventData.endDateTime),
          timeZone: 'America/Sao_Paulo'
        };
      }

      await calendar.events.update({
        calendarId: calendarId || 'primary',
        eventId,
        requestBody: event
      });

      return true;
    } catch (error: any) {
      if (error.code === 401 || error.message?.includes('invalid_grant')) {
        try {
          const newAccessToken = await this._refreshAccessToken(refreshToken);
          return await this.updateEvent(newAccessToken, refreshToken, calendarId, eventId, eventData);
        } catch (refreshError) {
          return false;
        }
      }

      return false;
    }
  }

  /**
   * Cancela (deleta) um evento do Google Calendar
   */
  async deleteEvent(
    accessToken: string,
    refreshToken: string,
    calendarId: string,
    eventId: string
  ): Promise<boolean> {
    try {
      this._setCredentials(accessToken, refreshToken);

      const calendar = calendarApi({ version: 'v3', auth: this.oauth2Client } as any);

      await calendar.events.delete({
        calendarId: calendarId || 'primary',
        eventId,
        sendUpdates: 'all' // Notifica participantes sobre o cancelamento
      });

      return true;
    } catch (error: any) {
      if (error.code === 401 || error.message?.includes('invalid_grant')) {
        try {
          const newAccessToken = await this._refreshAccessToken(refreshToken);
          return await this.deleteEvent(newAccessToken, refreshToken, calendarId, eventId);
        } catch (refreshError) {
          return false;
        }
      }

      return false;
    }
  }
}

export const googleCalendarService = new GoogleCalendarService();
