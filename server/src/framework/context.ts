import { authenticateSession } from "../auth.ts";
import type { SqlDatabase } from "../db.ts";
import { preferredStaffName, type SessionUser } from "../types.ts";
import type { SqlAdapter } from "./db.ts";

export const DEFAULT_TENANT_ID = "myciti";
export const DEFAULT_PROPERTY_ID = "myciti-kl";

export interface RequestContext {
  tenantId: string;
  propertyId: string;
  userId: string;
  roles: string[];
  department: string | null;
  displayName: string;
}

export interface ResolveContextInput {
  request: Request;
  sql: SqlAdapter;
  db: SqlDatabase;
  now: Date;
}

export type ResolveContext = (input: ResolveContextInput) => Promise<RequestContext | null>;

export function extractSessionToken(request: Request): string {
  const auth = request.headers.get("authorization") ?? "";
  if (auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const cookie = request.headers.get("cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [k, v] = part.trim().split("=");
    if (k === "myoa_session" && v) {
      try {
        return decodeURIComponent(v);
      } catch (err) {
        console.error("request_context.cookie_decode_failed", err instanceof Error ? err.message : String(err));
        return "";
      }
    }
  }
  return "";
}

export function requestContextFromSessionUser(
  user: SessionUser,
  overrides: { tenantId?: string; propertyId?: string } = {},
): RequestContext {
  const roles = user.roles && user.roles.length > 0 ? [...user.roles] : [user.role];
  const department = String(user.department ?? "").trim();
  return {
    tenantId: overrides.tenantId?.trim() || DEFAULT_TENANT_ID,
    propertyId: overrides.propertyId?.trim() || DEFAULT_PROPERTY_ID,
    userId: user.uid,
    roles,
    department: department ? department : null,
    displayName: preferredStaffName(user) || user.uid,
  };
}

export async function resolveCloudflareRequestContext(input: ResolveContextInput): Promise<RequestContext | null> {
  const token = extractSessionToken(input.request);
  if (!token) {
    console.error("request_context.unauthenticated", "missing session token");
    return null;
  }
  const session = await authenticateSession(input.db, token, input.now);
  if (!session) {
    console.error("request_context.unauthenticated", "session rejected");
    return null;
  }
  return requestContextFromSessionUser(session.user);
}

