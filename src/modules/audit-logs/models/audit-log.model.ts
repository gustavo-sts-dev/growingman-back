import mongoose, { Document, Schema } from 'mongoose';
import { env } from '../../../config/env';

export interface IAuditLog extends Document {
  action: string;
  userId?: mongoose.Types.ObjectId;
  ipAddress: string;
  userAgent?: string;
  endpoint?: string;
  method?: string;
  status: 'success' | 'failed' | 'blocked';
  details?: any;
  severity: 'low' | 'medium' | 'high' | 'critical';
  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>({
  action: {
    type: String,
    required: true,
    enum: [
      'login',
      'logout',
      'login_failed',
      'register',
      'password_change',
      'password_reset',
      'token_refresh',
      'access_denied',
      'suspicious_activity',
      'data_access',
      'data_modification',
      'permission_change',
      'rate_limit_exceeded',
      'csrf_validation_failed'
    ]
  },
  userId: {
    type: Schema.Types.ObjectId,
    ref: 'Barber',
    index: true
  },
  ipAddress: {
    type: String,
    required: true
  },
  userAgent: {
    type: String
  },
  endpoint: {
    type: String
  },
  method: {
    type: String,
    enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
  },
  status: {
    type: String,
    enum: ['success', 'failed', 'blocked'],
    required: true
  },
  details: {
    type: Schema.Types.Mixed
  },
  severity: {
    type: String,
    enum: ['low', 'medium', 'high', 'critical'],
    default: 'low'
  }
}, {
  timestamps: true
});

auditLogSchema.index({ userId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ ipAddress: 1, createdAt: -1 });
auditLogSchema.index({ status: 1, createdAt: -1 });
auditLogSchema.index({ severity: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

// TTL Index for retention
const retentionDays = 90; // Hardcoded or from env if available in runtime config
auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: retentionDays * 24 * 60 * 60 });

export const AuditLog = mongoose.model<IAuditLog>('AuditLog', auditLogSchema);
