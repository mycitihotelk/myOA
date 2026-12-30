import type { SqlDatabase } from "../db.ts";
import {
  handleStaffRequestCreatedEvent,
  handleStaffRequestDecidedEvent,
  type StaffRequestCreatedPayload,
  type StaffRequestDecidedPayload,
} from "../staff-requests.ts";

export const OPS_EVENT_TOPICS = [
  "room.assigned",
  "cleaning.started",
  "cleaning.finished",
  "pci.requested",
  "pci.completed",
  "maintenance.done",
  "guest_request.created",
  "guest_request.completed",
  "staff_request.created",
  "staff_request.decided",
  "roster.confirmed",
  "roster.overdue",
] as const;

export type OpsEventTopic = (typeof OPS_EVENT_TOPICS)[number];

export interface OpsEvent<T = unknown> {
  topic: OpsEventTopic;
  version: 1;
  tenantId: string;
  propertyId: string;
  idempotencyKey: string;
  occurredAt: string;
  actorId: string;
  payload: T;
}

export type OpsEventHandler<T = unknown> = (event: OpsEvent<T>) => Promise<void> | void;

export interface OpsEventBus {
  publish<T>(event: OpsEvent<T>): Promise<void>;
  subscribe<T = unknown>(topic: OpsEventTopic, handler: OpsEventHandler<T>): void;
}

export interface InMemoryOpsEventBus extends OpsEventBus {
  published: OpsEvent[];
}

export function createInMemoryEventBus(): InMemoryOpsEventBus {
  const handlers = new Map<OpsEventTopic, OpsEventHandler[]>();
  const published: OpsEvent[] = [];
  return {
    published,
    subscribe<T = unknown>(topic: OpsEventTopic, handler: OpsEventHandler<T>): void {
      const list = handlers.get(topic) ?? [];
      list.push(handler as OpsEventHandler);
      handlers.set(topic, list);
    },
    async publish<T>(event: OpsEvent<T>): Promise<void> {
      published.push(event as OpsEvent);
      const list = handlers.get(event.topic) ?? [];
      if (list.length === 0) {
        console.error("ops_event_bus.no_subscribers", event.topic, event.idempotencyKey);
      }
      for (const handler of list) {
        await handler(event);
      }
    },
  };
}

export interface DefaultOpsEventBusOptions {
  db: SqlDatabase;
}

export function createDefaultOpsEventBus(options: DefaultOpsEventBusOptions): OpsEventBus {
  const inner = createInMemoryEventBus();
  const seen = new Set<string>();
  const bus: OpsEventBus = {
    subscribe<T = unknown>(topic: OpsEventTopic, handler: OpsEventHandler<T>): void {
      inner.subscribe(topic, handler);
    },
    async publish<T>(event: OpsEvent<T>): Promise<void> {
      if (!event.idempotencyKey) {
        throw new Error("OpsEventBus.publish requires idempotencyKey");
      }
      if (seen.has(event.idempotencyKey)) {
        console.error("ops_event_bus.duplicate_skipped", event.topic, event.idempotencyKey);
        return;
      }
      seen.add(event.idempotencyKey);
      await inner.publish(event);
    },
  };
  bus.subscribe<StaffRequestCreatedPayload>("staff_request.created", (event) => handleStaffRequestCreatedEvent(options.db, event));
  bus.subscribe<StaffRequestDecidedPayload>("staff_request.decided", (event) => handleStaffRequestDecidedEvent(options.db, event));
  return bus;
}
