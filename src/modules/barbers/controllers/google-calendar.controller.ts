import { FastifyRequest, FastifyReply } from 'fastify';
import { googleCalendarService } from '../../../shared/services/google-calendar.service';
import { Barber } from '../models/barber.model';
import { AppError } from '../../../shared/errors/AppError';

class GoogleCalendarController {
  /**
   * Retorna a URL de autorização OAuth do Google
   */
  async getAuthUrl(request: FastifyRequest, reply: FastifyReply) {
    try {
      const user = request.user as any;

      // Criar token de estado seguro com o ID do usuário
      const state = request.server.jwt.sign({ id: user.id, type: 'access' }, { expiresIn: '10m' });

      const authUrl = googleCalendarService.getAuthUrl(state);
      return reply.status(200).send({ authUrl });
    } catch (error: any) {
      throw new AppError(error.message || 'Failed to generate auth URL', 500);
    }
  }

  /**
   * Callback do OAuth - recebe o código e salva os tokens
   */
  async handleCallback(
    request: FastifyRequest<{
      Querystring: { code: string; state?: string };
    }>,
    reply: FastifyReply
  ) {
    try {
      const { code, state } = request.query;

      if (!code) {
        throw new AppError('Authorization code is required', 400);
      }

      if (!state) {
        throw new AppError('State parameter is missing', 400);
      }

      let userId: string;

      try {
        const decoded = request.server.jwt.verify(state) as { id: string };
        userId = decoded.id;
      } catch (err) {
        throw new AppError('Invalid or expired state parameter', 400);
      }

      // Trocar código por tokens
      const { accessToken, refreshToken } = await googleCalendarService.getTokensFromCode(code);

      // Salvar tokens no barbeiro
      await Barber.findByIdAndUpdate(userId, {
        googleAccessToken: accessToken,
        googleRefreshToken: refreshToken,
        googleCalendarId: 'primary' // Pode ser customizado depois
      });

      return reply.status(200).send({
        success: true,
        message: 'Google Calendar connected successfully'
      });
    } catch (error: any) {
      console.error('Error in Google Calendar callback:', error);
      throw new AppError(error.message || 'Failed to connect Google Calendar', 500);
    }
  }

  /**
   * Desconecta o Google Calendar do barbeiro
   */
  async disconnect(request: FastifyRequest, reply: FastifyReply) {
    try {
      const user = request.user as any;

      await Barber.findByIdAndUpdate(user.id, {
        googleAccessToken: null,
        googleRefreshToken: null,
        googleCalendarId: null
      });

      return reply.status(200).send({
        success: true,
        message: 'Google Calendar disconnected successfully'
      });
    } catch (error: any) {
      throw new AppError(error.message || 'Failed to disconnect Google Calendar', 500);
    }
  }

  /**
   * Verifica se o barbeiro tem Google Calendar conectado
   */
  async getStatus(request: FastifyRequest, reply: FastifyReply) {
    try {
      const user = request.user as any;

      const barber = await Barber.findById(user.id)
        .select('+googleAccessToken +googleRefreshToken googleCalendarId');

      const isConnected = !!(barber?.googleAccessToken && barber?.googleRefreshToken);

      return reply.status(200).send({
        connected: isConnected,
        calendarId: barber?.googleCalendarId || null
      });
    } catch (error: any) {
      throw new AppError(error.message || 'Failed to get Google Calendar status', 500);
    }
  }
}

export const googleCalendarController = new GoogleCalendarController();
