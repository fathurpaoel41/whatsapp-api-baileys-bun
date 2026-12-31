import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { env } from '../config/env.ts';
import { getDb } from '../db/client.ts';
import { waWebhookDeliveries } from '../db/schema.ts';
import type { WebhookEventName } from '../types/contracts.ts';
import { createChildLogger } from '../utils/logger.ts';

const webhookLogger = createChildLogger({ module: 'webhook-dispatcher' });

const MAX_RESPONSE_BODY_LENGTH = 2000;
const REQUEST_TIMEOUT_MS = 10_000;
const BACKOFF_DELAYS_MS = [1000, 5000, 15000] as const;

export interface WebhookTargetSession {
  sessionId: string;
  tenantId?: string | null;
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  webhookEvents?: string[] | null;
}

export interface WebhookEnvelope {
  event: WebhookEventName;
  sessionId: string;
  tenantId: string | null;
  timestamp: string;
  data: Record<string, unknown>;
}

/**
 * Computes HMAC-SHA256 webhook signature using `<timestamp>.<rawBody>`.
 */
export function computeWebhookSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
): string {
  const hmacHex = createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  return `sha256=${hmacHex}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function truncateBody(body: string | null): string | null {
  if (!body) return null;
  if (body.length <= MAX_RESPONSE_BODY_LENGTH) return body;
  return `${body.slice(0, MAX_RESPONSE_BODY_LENGTH)}... [truncated]`;
}

/**
 * Dispatches signed webhook events asynchronously with retry backoff
 * and delivery audit logging in `wa_webhook_deliveries`.
 */
export class WebhookDispatcher {
  private readonly maxAttempts = 3;
  private readonly backoffDelaysMs: readonly number[];

  constructor(options?: { backoffDelaysMs?: readonly number[] }) {
    this.backoffDelaysMs = options?.backoffDelaysMs ?? BACKOFF_DELAYS_MS;
  }

  dispatch(
    session: WebhookTargetSession,
    eventName: WebhookEventName,
    data: Record<string, unknown>,
  ): void {
    const targetUrl =
      session.webhookUrl?.trim() || env.GLOBAL_WEBHOOK_URL?.trim() || '';
    if (!targetUrl) {
      return;
    }

    if (
      Array.isArray(session.webhookEvents) &&
      session.webhookEvents.length > 0 &&
      !session.webhookEvents.includes(eventName)
    ) {
      return;
    }

    const secret =
      session.webhookSecret ?? env.GLOBAL_WEBHOOK_SECRET ?? '';
    const timestamp = new Date().toISOString();
    const envelope: WebhookEnvelope = {
      event: eventName,
      sessionId: session.sessionId,
      tenantId: session.tenantId ?? null,
      timestamp,
      data,
    };

    const rawBody = JSON.stringify(envelope);

    void this.enqueueAndDeliver({
      sessionId: session.sessionId,
      eventName,
      targetUrl,
      secret,
      timestamp,
      envelope,
      rawBody,
    }).catch((err) => {
      webhookLogger.error(
        { sessionId: session.sessionId, event: eventName, targetUrl, err },
        '[WEBHOOK] Terjadi error tak terduga pada pipeline pengiriman webhook',
      );
    });
  }

  private async enqueueAndDeliver(params: {
    sessionId: string;
    eventName: WebhookEventName;
    targetUrl: string;
    secret: string;
    timestamp: string;
    envelope: WebhookEnvelope;
    rawBody: string;
  }): Promise<void> {
    let deliveryId: string | null = null;

    try {
      const db = getDb();
      const [inserted] = await db
        .insert(waWebhookDeliveries)
        .values({
          sessionId: params.sessionId,
          eventName: params.eventName,
          targetUrl: params.targetUrl,
          payload: params.envelope as unknown as Record<string, unknown>,
          attempts: 0,
          status: 'PENDING',
        })
        .returning({ id: waWebhookDeliveries.id });

      deliveryId = inserted?.id ?? null;
    } catch (err) {
      webhookLogger.warn(
        { sessionId: params.sessionId, event: params.eventName, err },
        '[WEBHOOK] Gagal mencatat log awal pengiriman webhook; tetap melanjutkan pengiriman',
      );
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Webhook-Event': params.eventName,
      'X-Webhook-Session': params.sessionId,
      'X-Webhook-Timestamp': params.timestamp,
    };

    if (params.secret) {
      headers['X-Webhook-Signature'] = computeWebhookSignature(
        params.secret,
        params.timestamp,
        params.rawBody,
      );
    }

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let responseStatus: number | null = null;
      let responseBody: string | null = null;
      let delivered = false;

      try {
        const response = await fetch(params.targetUrl, {
          method: 'POST',
          headers,
          body: params.rawBody,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        responseStatus = response.status;
        responseBody = truncateBody(await response.text().catch(() => null));
        delivered = response.ok;
      } catch (err) {
        responseBody = truncateBody(
          err instanceof Error ? err.message : String(err),
        );
      }

      if (delivered) {
        webhookLogger.info(
          {
            sessionId: params.sessionId,
            event: params.eventName,
            targetUrl: params.targetUrl,
            status: responseStatus,
          },
          '[WEBHOOK] Webhook berhasil dikirim',
        );
        await this.updateDeliveryRecord(deliveryId, {
          attempts: attempt,
          status: 'DELIVERED',
          responseStatus,
          responseBody,
          nextRetryAt: null,
          deliveredAt: new Date(),
        });
        return;
      }

      const isLastAttempt = attempt >= this.maxAttempts;
      if (isLastAttempt) {
        webhookLogger.error(
          {
            sessionId: params.sessionId,
            event: params.eventName,
            targetUrl: params.targetUrl,
            attempts: attempt,
            status: responseStatus,
          },
          '[WEBHOOK] Gagal mengirim webhook setelah percobaan maksimal',
        );
        await this.updateDeliveryRecord(deliveryId, {
          attempts: attempt,
          status: 'FAILED',
          responseStatus,
          responseBody,
          nextRetryAt: null,
        });
        return;
      }

      const delayMs =
        this.backoffDelaysMs[attempt - 1] ??
        this.backoffDelaysMs[this.backoffDelaysMs.length - 1] ??
        1000;
      const nextRetryAt = new Date(Date.now() + delayMs);

      webhookLogger.warn(
        {
          sessionId: params.sessionId,
          event: params.eventName,
          targetUrl: params.targetUrl,
          attempt,
          status: responseStatus,
          delayMs,
        },
        '[WEBHOOK] Pengiriman webhook gagal; menjadwalkan retry',
      );

      await this.updateDeliveryRecord(deliveryId, {
        attempts: attempt,
        status: 'RETRYING',
        responseStatus,
        responseBody,
        nextRetryAt,
      });

      await sleep(delayMs);
    }
  }

  private async updateDeliveryRecord(
    deliveryId: string | null,
    values: {
      attempts: number;
      status: 'DELIVERED' | 'RETRYING' | 'FAILED';
      responseStatus: number | null;
      responseBody: string | null;
      nextRetryAt: Date | null;
      deliveredAt?: Date | null;
    },
  ): Promise<void> {
    if (!deliveryId) return;

    try {
      const db = getDb();
      await db
        .update(waWebhookDeliveries)
        .set(values)
        .where(eq(waWebhookDeliveries.id, deliveryId));
    } catch (err) {
      webhookLogger.warn(
        { deliveryId, status: values.status, err },
        '[WEBHOOK] Gagal memperbarui status audit pengiriman webhook',
      );
    }
  }
}

export const webhookDispatcher = new WebhookDispatcher();
