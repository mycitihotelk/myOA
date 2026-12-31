import type { Hono } from "hono";
import { jsonResponse, readJsonObject, requireStaffActor, resolveSql, type OpsAppDeps } from "./ops-app-helpers.ts";
import { ApiError } from "./db.ts";
import { opsScopeFromContext } from "./framework/ops-scope.ts";
import { createDefaultOpsEventBus } from "./framework/event-bus.ts";
import { completeGuestRequest, createGuestRequest, listGuestRequests } from "./guest-requests.ts";
import { applyWorkflowAction, assertFloorStockBeforeRoomStart, getWorkflow, runDispatch, trackManualAssignment, type WorkflowAction } from "./hk-workflow.ts";
import { createMaintenanceTicket, listMaintenanceTickets, resolveMaintenanceTicket } from "./maintenance-tickets.ts";
import {
  assignOrUpdateRoomTask,
  claimHousekeepingTask,
  claimLostAndFoundItem,
  createLinenVendorBatch,
  createLostAndFoundItem,
  createMaintenanceInventoryItem,
  createPurchaseRequest,
  getLostAndFoundDetail,
  listHousekeepingShiftStaff,
  listLinenVendorBatches,
  listLostAndFoundMasked,
  listMaintenanceInventory,
  listRooms,
  recordLinenVendorReturn,
  updateMaintenanceInventoryItem,
  updateRoomStatus,
} from "./operations.ts";
import { canViewMaintenanceInventory, canViewMaintenanceTeamTools } from "./rbac.ts";
import { createPci, createRoomBlockRequest, listActivePci, listRoomBlocks, updatePci } from "./room-requests.ts";
import type { MyoaEnv } from "./types.ts";

interface OpsBindings {
  Bindings: MyoaEnv;
}

export function mountOpsModuleRoutes(app: Hono<OpsBindings>, deps: OpsAppDeps): void {
  const withActor = async (c: { req: { raw: Request }; env: MyoaEnv }) => {
    const now = deps.now ?? new Date();
    const { sql, db } = resolveSql(deps, c.env);
    const { ctx, actor } = await requireStaffActor(c.req.raw, deps, sql, db, now);
    const eventBus = deps.eventBus ?? createDefaultOpsEventBus({ db });
    const scope = opsScopeFromContext(ctx, eventBus, sql);
    return { now, sql, db, ctx, actor, scope, request: c.req.raw };
  };

  app.get("/api/rooms", async (c) => {
    const { db, scope, request } = await withActor(c);
    const floorParam = new URL(request.url).searchParams.get("floor");
    return jsonResponse(request, { rooms: await listRooms(db, floorParam ? Number(floorParam) : undefined, scope) });
  });

  app.patch("/api/rooms/:roomNumber", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      occupancyStatus?: string;
      cleanlinessStatus?: string;
      inspectionStatus?: string;
      blockStatus?: string;
      maintenanceStatus?: string;
    };
    const roomNumber = decodeURIComponent(c.req.param("roomNumber"));
    const room = await updateRoomStatus(db, actor, roomNumber, body, now, scope);
    if (body.blockStatus === "dnd" || body.blockStatus === "refused") {
      try {
        await runDispatch(db, now, scope);
      } catch (err) {
        console.error("hk_dispatch.skipped_after_dnd", roomNumber, err instanceof Error ? err.message : String(err));
      }
    }
    return jsonResponse(request, { room });
  });

  app.post("/api/rooms/:roomNumber/assign", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      assigneeUid?: string | null;
      assigneeName?: string | null;
      action?: "assign" | "start" | "complete" | "inspect";
      taskType?: "checkout" | "stayover" | "deep_clean" | "inspection" | "turndown";
      expectedMinutes?: number;
    };
    const roomNumber = decodeURIComponent(c.req.param("roomNumber"));
    if ((body.action ?? "assign") === "start") {
      await assertFloorStockBeforeRoomStart(db, actor, roomNumber, now, scope);
    }
    const res = await assignOrUpdateRoomTask(db, actor, roomNumber, body, now, scope);
    if (body.action === "complete") {
      try {
        await runDispatch(db, now, scope);
      } catch (err) {
        console.error("hk_dispatch.skipped_after_complete", roomNumber, err instanceof Error ? err.message : String(err));
      }
    } else if (res.task) {
      await trackManualAssignment(db, String(res.task.id), now, scope);
    } else {
      console.error("track_manual_assignment.skipped", roomNumber, "assign returned no task");
    }
    return jsonResponse(request, res);
  });

  app.get("/api/room-blocks", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, await listRoomBlocks(db, actor, now, scope));
  });
  app.post("/api/room-blocks", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request);
    return jsonResponse(request, await createRoomBlockRequest(db, actor, body, now, scope), 201);
  });

  app.get("/api/pci", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    return jsonResponse(request, await listActivePci(db, actor, scope));
  });
  app.post("/api/pci", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request);
    return jsonResponse(request, await createPci(db, actor, body, now, scope), 201);
  });
  app.patch("/api/pci/:id", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request);
    return jsonResponse(request, await updatePci(db, actor, decodeURIComponent(c.req.param("id")), body, now, scope));
  });

  app.get("/api/housekeeping/shift-staff", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const shift = await listHousekeepingShiftStaff(db, actor, now, scope);
    return jsonResponse(request, { ...shift, workflow: await getWorkflow(db, actor, now, scope) });
  });
  app.get("/api/housekeeping/workflow", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { workflow: await getWorkflow(db, actor, now, scope) });
  });
  app.post("/api/housekeeping/workflow", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as unknown as WorkflowAction;
    return jsonResponse(request, await applyWorkflowAction(db, actor, body, now, scope));
  });

  const claimTask = async (c: { req: { raw: Request; param: (name: string) => string }; env: MyoaEnv }) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const taskId = decodeURIComponent(c.req.param("taskId"));
    const task = await claimHousekeepingTask(db, actor, taskId, now, scope);
    if (task?.id) await trackManualAssignment(db, String(task.id), now, scope);
    else console.error("task_claim.skipped_duty_eval", taskId, "claim returned no task");
    return jsonResponse(request, { task });
  };
  app.post("/api/housekeeping/tasks/:taskId/claim", claimTask);
  app.post("/api/operations/tasks/:taskId/claim", claimTask);

  app.get("/api/maintenance/inventory", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    if (!canViewMaintenanceInventory(actor)) {
      throw new ApiError(403, "FORBIDDEN", "Maintenance inventory is visible only to Maintenance, Accounts, HM, Admin, and Superuser.");
    }
    return jsonResponse(request, { items: await listMaintenanceInventory(db, scope) });
  });
  app.post("/api/maintenance/inventory", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      adminMode?: boolean;
      sku: string;
      name: string;
      category: string;
      unit?: string;
      quantity: number;
      minStock?: number;
      location?: string;
    };
    const adminMode = body.adminMode === true || request.headers.get("x-admin-mode") === "true";
    return jsonResponse(request, { item: await createMaintenanceInventoryItem(db, actor, adminMode, body, now, scope) }, 201);
  });
  app.patch("/api/maintenance/inventory/:id", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      adminMode?: boolean;
      quantity?: number;
      minStock?: number;
      location?: string;
      name?: string;
    };
    const adminMode = body.adminMode === true || request.headers.get("x-admin-mode") === "true";
    return jsonResponse(request, {
      item: await updateMaintenanceInventoryItem(db, actor, adminMode, decodeURIComponent(c.req.param("id")), body, now, scope),
    });
  });
  app.post("/api/maintenance/purchase-requests", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      inventoryId?: string | null;
      itemName: string;
      quantity: number;
      estimatedCost?: number;
      vendorName?: string;
      reason?: string;
    };
    if (!canViewMaintenanceTeamTools(actor)) {
      throw new ApiError(403, "FORBIDDEN", "Maintenance item requests are available only to the Maintenance team, HM, Admin, and Superuser.");
    }
    return jsonResponse(request, { purchaseRequest: await createPurchaseRequest(db, actor, body, now, scope) }, 201);
  });

  app.get("/api/maintenance/tickets", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    return jsonResponse(request, { tickets: await listMaintenanceTickets(db, actor, scope) });
  });
  app.post("/api/maintenance/tickets", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request);
    return jsonResponse(request, { ticket: await createMaintenanceTicket(db, actor, body, now, scope) }, 201);
  });
  app.post("/api/maintenance/tickets/:id/resolve", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { ticket: await resolveMaintenanceTicket(db, actor, decodeURIComponent(c.req.param("id")), now, scope) });
  });

  const listLinen = async (c: { req: { raw: Request }; env: MyoaEnv }) => {
    const { db, actor, scope, request } = await withActor(c);
    return jsonResponse(request, { batches: await listLinenVendorBatches(db, actor, scope) });
  };
  const createLinen = async (c: { req: { raw: Request }; env: MyoaEnv }) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      vendorName: string;
      manifestNo: string;
      sentDate: string;
      sentItems: Record<string, number>;
    };
    return jsonResponse(request, { batch: await createLinenVendorBatch(db, actor, body, now, scope) }, 201);
  };
  app.get("/api/linen/batches", listLinen);
  app.get("/api/operations/linen/batches", listLinen);
  app.post("/api/linen/batches", createLinen);
  app.post("/api/operations/linen/batches", createLinen);

  const returnLinen = async (c: { req: { raw: Request; param: (name: string) => string }; env: MyoaEnv }) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as {
      returnedItems: Record<string, number>;
      claimAmount?: number;
      claimNotes?: string;
      invoiceNo?: string;
      invoiceAmount?: number;
    };
    return jsonResponse(request, { batch: await recordLinenVendorReturn(db, actor, decodeURIComponent(c.req.param("batchId")), body, now, scope) });
  };
  app.post("/api/linen/batches/:batchId/return", returnLinen);
  app.post("/api/operations/linen/batches/:batchId/return", returnLinen);

  const listLf = async (c: { req: { raw: Request }; env: MyoaEnv }) => {
    const { db, scope, request } = await withActor(c);
    return jsonResponse(request, { items: await listLostAndFoundMasked(db, scope) });
  };
  const createLf = async (c: { req: { raw: Request }; env: MyoaEnv }) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request);
    return jsonResponse(request, { item: await createLostAndFoundItem(db, actor, body, now, scope) }, 201);
  };
  app.get("/api/lost-and-found", listLf);
  app.get("/api/operations/lost-found", listLf);
  app.post("/api/lost-and-found", createLf);
  app.post("/api/operations/lost-found", createLf);

  const claimLf = async (c: { req: { raw: Request; param: (name: string) => string }; env: MyoaEnv }) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request) as { claimantName: string; claimantIdFull?: string; notes?: string };
    return jsonResponse(request, { item: await claimLostAndFoundItem(db, actor, decodeURIComponent(c.req.param("id")), body, now, scope) });
  };
  const detailLf = async (c: { req: { raw: Request; param: (name: string) => string }; env: MyoaEnv }) => {
    const { db, actor, scope, request } = await withActor(c);
    return jsonResponse(request, { item: await getLostAndFoundDetail(db, actor, decodeURIComponent(c.req.param("id")), scope) });
  };
  app.post("/api/lost-and-found/:id/claim", claimLf);
  app.post("/api/operations/lost-found/:id/claim", claimLf);
  app.get("/api/lost-and-found/:id", detailLf);
  app.get("/api/operations/lost-found/:id", detailLf);

  app.get("/api/guest-requests", async (c) => {
    const { db, actor, scope, request } = await withActor(c);
    return jsonResponse(request, { guestRequests: await listGuestRequests(db, actor, scope) });
  });
  app.post("/api/guest-requests", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    const body = await readJsonObject(request);
    return jsonResponse(request, { guestRequest: await createGuestRequest(db, actor, body, now, scope) }, 201);
  });
  app.post("/api/guest-requests/:id/complete", async (c) => {
    const { db, actor, now, scope, request } = await withActor(c);
    return jsonResponse(request, { guestRequest: await completeGuestRequest(db, actor, decodeURIComponent(c.req.param("id")), now, scope) });
  });
}
