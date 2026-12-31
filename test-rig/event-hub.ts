import type { ServerResponse } from "node:http";
import { AsyncLocalStorage } from "node:async_hooks";
import { createDefaultOpsEventBus, type OpsEvent, type OpsEventBus, type OpsEventHandler, type OpsEventTopic } from "../server/src/framework/event-bus.ts";
import type { SqlDatabase } from "../server/src/db.ts";

export interface ActionCaptureStore {
  events: OpsEvent[];
}

export const actionCapture = new AsyncLocalStorage<ActionCaptureStore>();

export function createRecordingEventBus(db: SqlDatabase): OpsEventBus {
  const inner = createDefaultOpsEventBus({ db });
  return {
    subscribe<T = unknown>(topic: OpsEventTopic, handler: OpsEventHandler<T>): void {
      inner.subscribe(topic, handler);
    },
    async publish<T>(event: OpsEvent<T>): Promise<void> {
      const store = actionCapture.getStore();
      if (store) store.events.push(event as OpsEvent);
      else console.error("test_rig.event_outside_request", event.topic, event.idempotencyKey);
      await inner.publish(event);
    },
  };
}

export class RigEventHub {
  private readonly clients = new Set<ServerResponse>();
  private heartbeat: NodeJS.Timeout | null = null;

  add(res: ServerResponse): void {
    this.clients.add(res);
    res.write(": connected\n\n");
    if (!this.heartbeat) {
      this.heartbeat = setInterval(() => {
        for (const client of this.clients) {
          try {
            client.write(": ping\n\n");
          } catch (err) {
            console.error("test_rig.sse_heartbeat_failed", err instanceof Error ? err.message : String(err));
            this.clients.delete(client);
          }
        }
      }, 15000);
      this.heartbeat.unref();
    }
  }

  remove(res: ServerResponse): void {
    this.clients.delete(res);
    if (this.clients.size === 0 && this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  broadcast(payload: unknown): void {
    const data = "data: " + JSON.stringify(payload) + "\n\n";
    for (const client of this.clients) {
      try {
        client.write(data);
      } catch (err) {
        console.error("test_rig.sse_broadcast_failed", err instanceof Error ? err.message : String(err));
        this.clients.delete(client);
      }
    }
  }

  close(): void {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
    for (const client of this.clients) {
      try {
        client.end();
      } catch (err) {
        console.error("test_rig.sse_close_failed", err instanceof Error ? err.message : String(err));
      }
    }
    this.clients.clear();
  }
}
