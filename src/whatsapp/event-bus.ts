import type { SessionStreamEvent } from '../types/contracts.ts';
import { createChildLogger } from '../utils/logger.ts';

export type SessionEventListener = (event: SessionStreamEvent) => void;

const busLogger = createChildLogger({ module: 'session-event-bus' });

/**
 * In-memory per-session pub/sub event bus used for SSE streams.
 * Listener errors are caught and isolated so a slow or broken client
 * never disrupts the Baileys socket event loop.
 */
export class SessionEventBus {
  private readonly listeners = new Map<string, Set<SessionEventListener>>();

  emit(sessionId: string, event: SessionStreamEvent): void {
    const sessionListeners = this.listeners.get(sessionId);
    if (!sessionListeners || sessionListeners.size === 0) {
      return;
    }

    for (const listener of Array.from(sessionListeners)) {
      try {
        listener(event);
      } catch (err) {
        busLogger.warn(
          { sessionId, event: event.event, err },
          'SSE listener threw an error; ignoring to protect session loop',
        );
      }
    }
  }

  subscribe(sessionId: string, listener: SessionEventListener): () => void {
    let sessionListeners = this.listeners.get(sessionId);
    if (!sessionListeners) {
      sessionListeners = new Set<SessionEventListener>();
      this.listeners.set(sessionId, sessionListeners);
    }

    sessionListeners.add(listener);

    return () => {
      const current = this.listeners.get(sessionId);
      if (!current) return;

      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  getListenerCount(sessionId?: string): number {
    if (sessionId !== undefined) {
      return this.listeners.get(sessionId)?.size ?? 0;
    }

    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }
}

export const sessionEventBus = new SessionEventBus();
