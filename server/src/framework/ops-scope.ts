import type { SqlDatabase } from "../db.ts";
import { DEFAULT_PROPERTY_ID, DEFAULT_TENANT_ID, type RequestContext } from "./context.ts";
import { createSqlAdapterFromSqlDatabase, type SqlAdapter } from "./db.ts";
import type { OpsEvent, OpsEventBus, OpsEventTopic } from "./event-bus.ts";

export interface OpsTenantScope {
  tenantId: string;
  propertyId: string;
  eventBus?: OpsEventBus;
  sql?: SqlAdapter;
}

export function defaultOpsScope(overrides: Partial<OpsTenantScope> = {}): OpsTenantScope {
  return {
    tenantId: overrides.tenantId?.trim() || DEFAULT_TENANT_ID,
    propertyId: overrides.propertyId?.trim() || DEFAULT_PROPERTY_ID,
    eventBus: overrides.eventBus,
    sql: overrides.sql,
  };
}

export function opsScopeFromContext(
  ctx: RequestContext,
  eventBus?: OpsEventBus,
  sql?: SqlAdapter,
): OpsTenantScope {
  return defaultOpsScope({
    tenantId: ctx.tenantId,
    propertyId: ctx.propertyId,
    eventBus,
    sql,
  });
}

export function sqlFromScope(db: SqlDatabase, scope: OpsTenantScope): SqlAdapter {
  return scope.sql ?? createSqlAdapterFromSqlDatabase(db);
}

export function omitTenantId<T extends Record<string, unknown>>(row: T): Omit<T, "tenant_id"> {
  const { tenant_id: _tenantId, ...rest } = row;
  return rest;
}

export function omitTenantIdRows<T extends Record<string, unknown>>(rows: T[]): Array<Omit<T, "tenant_id">> {
  return rows.map((row) => omitTenantId(row));
}

export function workflowDocId(tenantId: string): string {
  return tenantId === DEFAULT_TENANT_ID ? "current" : "current:" + tenantId;
}

export function rosterRowId(tenantId: string, uid: string, yearMonth: string): string {
  return tenantId === DEFAULT_TENANT_ID ? uid + "_" + yearMonth : tenantId + ":" + uid + "_" + yearMonth;
}

export async function publishOpsEvent<T>(
  scope: OpsTenantScope,
  event: Omit<OpsEvent<T>, "version" | "tenantId" | "propertyId"> & { version?: 1 },
): Promise<void> {
  if (!scope.eventBus) {
    console.error("ops_event_bus.publish_skipped", event.topic, event.idempotencyKey, "no event bus on scope");
    return;
  }
  await scope.eventBus.publish<T>({
    topic: event.topic,
    version: 1,
    tenantId: scope.tenantId,
    propertyId: scope.propertyId,
    idempotencyKey: event.idempotencyKey,
    occurredAt: event.occurredAt,
    actorId: event.actorId,
    payload: event.payload,
  });
}

export function opsEventKey(topic: OpsEventTopic, tenantId: string, entityId: string, extra?: string | number): string {
  return extra === undefined ? `${topic}:${tenantId}:${entityId}` : `${topic}:${tenantId}:${entityId}:${extra}`;
}
