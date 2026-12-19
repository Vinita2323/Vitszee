import { jest, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "@jest/globals";
import mongoose from "mongoose";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import { startMemoryMongo, prepareCollections, clearAll, stopMemoryMongo } from "./helpers/memoryMongo.js";

// Every Delhivery call goes through this mock: nothing leaves the machine.
const mockAxios = jest.fn();
const mockOrderFindOne = jest.fn();
// Order lookups: createForwardOrder populates, the manual pickup selects the status.
const orderLookup = (status) => ({ select: () => ({ lean: async () => status }) });

jest.unstable_mockModule("axios", () => ({ default: mockAxios }));
// The routes file also mounts Delhivery Local, which these tests do not exercise.
jest.unstable_mockModule("../app/controller/delhiveryLocalController.js", () => ({
  getDelhiveryLocalSettings: jest.fn(),
  getLocalOverviewHandler: jest.fn(),
  markCodReceivedHandler: jest.fn(),
  updateDelhiveryLocalSettings: jest.fn(),
  testLocalConnection: jest.fn(),
  getLocalQuoteHandler: jest.fn(),
  triggerLocalOrderCreation: jest.fn(),
  confirmLocalOrderHandler: jest.fn(),
  triggerLocalCancellation: jest.fn(),
  syncLocalTracking: jest.fn(),
  handleLocalWebhook: jest.fn(),
}));
jest.unstable_mockModule("../app/models/setting.js", () => ({
  default: { findOne: () => ({ lean: async () => ({}) }) },
}));
jest.unstable_mockModule("../app/models/order.js", () => ({
  default: { findOne: mockOrderFindOne, findOneAndUpdate: jest.fn().mockResolvedValue(null), updateOne: jest.fn() },
}));
jest.unstable_mockModule("../app/models/seller.js", () => ({ default: { updateOne: jest.fn() } }));
jest.unstable_mockModule("../app/services/orderSocketEmitter.js", () => ({
  emitOrderStatusUpdate: jest.fn(),
  emitToCustomer: jest.fn(),
  emitToSeller: jest.fn(),
}));
jest.unstable_mockModule("../app/modules/notifications/notification.emitter.js", () => ({
  emitNotificationEvent: jest.fn(),
}));
jest.unstable_mockModule("../app/services/orderSettlement.js", () => ({ applyDeliveredSettlement: jest.fn() }));
jest.unstable_mockModule("../app/services/orderCompensation.js", () => ({ compensateOrderCancellation: jest.fn() }));

Object.assign(process.env, {
  DELHIVERY_ENVIRONMENT: "production",
  DELHIVERY_API_TOKEN: "test-token-not-real",
  DELHIVERY_STAGING_API_TOKEN: "test-token-not-real",
  DELHIVERY_AUTO_PICKUP_REQUEST: "true",
  DELHIVERY_AUTO_SERVICEABILITY_CHECK: "false",
  DELHIVERY_SHIPPING_MODE: "Express",
  DELHIVERY_PICKUP_TIME: "16:00:00",
  DELHIVERY_PICKUP_CUTOFF_HOUR: "14",
});

const { default: Shipment } = await import("../app/models/shipment.js");
const { default: Slot } = await import("../app/models/delhiveryPickupSlot.js");
const { default: WebhookEventLog } = await import("../app/models/webhookEventLog.js");
const { createForwardOrder, trackForwardOrder } = await import("../app/services/delhivery/delhiveryForwardService.js");
const { createPickupRequest, requestOrderPickup, resolvePickupDate, istDateString } = await import(
  "../app/services/delhivery/delhiveryPickupService.js"
);
const { processDelhiveryWebhook } = await import("../app/services/delhivery/delhiveryWebhookService.js");

const reply = (data, status = 200) => ({ status, data, headers: {} });
const httpError = (status, data) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
const timeout = () => Object.assign(new Error("timeout of 20000ms exceeded"), { code: "ECONNABORTED" });

// Queued Delhivery answers per endpoint; the last one repeats.
let api;
const calls = (path) => mockAxios.mock.calls.map((c) => c[0]).filter((c) => c.url.includes(path));
const next = (key) => (api[key].length > 1 ? api[key].shift() : api[key][0]);
let waybill = 1000;

function order(id, overrides = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    orderId: id,
    workflowStatus: "DELIVERY_SEARCH",
    createdAt: new Date(),
    customer: { name: "Test Customer", phone: "9876543210" },
    seller: {
      _id: new mongoose.Types.ObjectId(),
      shopName: "Store",
      phone: "9876543211",
      address: "8th main",
      city: "Ahmedabad",
      state: "Gujarat",
      pincode: "382480",
      delhiveryWarehouse: { name: "WH-A" },
    },
    address: { name: "C", phone: "9876543210", address: "Door 12", city: "Ahmedabad", state: "Gujarat", pincode: "382470" },
    items: [{ name: "Apples", quantity: 1 }],
    paymentBreakdown: { grandTotal: 300 },
    paymentMode: "ONLINE",
    save: jest.fn().mockResolvedValue(true),
    ...overrides,
  };
}

async function manifest(id, overrides) {
  const doc = order(id, overrides);
  mockOrderFindOne.mockReturnValue({ populate: () => ({ populate: () => ({ populate: async () => doc }) }) });
  await createForwardOrder(id);
  mockOrderFindOne.mockReturnValue(orderLookup(null));
  return Shipment.findOne({ internalOrderId: id }).lean();
}

const load = (id) => Shipment.findOne({ internalOrderId: id }).lean();
const manifestBody = () => JSON.parse(new URLSearchParams(calls("/api/cmu/create.json").at(-1).data).get("data"));

beforeAll(async () => {
  await startMemoryMongo();
  await prepareCollections([Shipment, Slot, WebhookEventLog]);
}, 120000);
afterAll(stopMemoryMongo);

beforeEach(async () => {
  await clearAll();
  mockOrderFindOne.mockReset();
  mockOrderFindOne.mockReturnValue(orderLookup(null));
  api = {
    create: [null],
    pickup: [reply({ pickup_id: 555, pickup_date: "x" })],
    track: [reply({ ShipmentData: [] })],
  };
  mockAxios.mockReset();
  mockAxios.mockImplementation(async ({ url }) => {
    let answer;
    if (url.includes("/api/cmu/create.json")) {
      answer =
        next("create") ||
        reply({ success: true, upload_wbn: "UPL1", packages: [{ status: "Success", waybill: String(++waybill) }] });
    } else if (url.includes("/fm/request/new/")) answer = next("pickup");
    else if (url.includes("/api/v1/packages/json/")) answer = next("track");
    // City/state are looked up from the pincode even with the serviceability check off.
    else if (url.includes("/c/api/pin-codes/json/")) answer = reply({ delivery_codes: [] });
    else throw new Error(`Unexpected Delhivery call: ${url}`);
    if (answer instanceof Error) throw answer;
    return answer;
  });
});

describe("shipment creation", () => {
  it.each([
    ["ONLINE", "Prepaid", 0],
    ["COD", "COD", 300],
  ])("%s manifests as %s and schedules a pickup", async (paymentMode, mode, cod) => {
    const s = await manifest(`O-${mode}`, { paymentMode });
    expect(manifestBody().shipments[0]).toMatchObject({ payment_mode: mode, cod_amount: cod, shipping_mode: "Express" });
    expect(s).toMatchObject({ shipmentStatus: "ORDER_CREATED", pickupStatus: "SCHEDULED", pickupRequestId: "555", deliveryProvider: "delhivery" });
    expect(s.manifestRequest).toMatchObject({ pickup_location: "WH-A", payment_mode: mode, cod_amount: cod, shipping_mode: "Express" });
    expect(JSON.stringify(s.manifestRequest)).not.toContain("9876543210");
    expect(s.manifestResponse.upload_wbn).toBe("UPL1");
    expect(s.pickupAttempts).toHaveLength(1);
    expect(s.pickupAttempts[0]).toMatchObject({
      success: true, outcome: "SCHEDULED", pickupRequestId: "555", warehouse: "WH-A", pickupTime: "16:00:00",
      httpStatus: 200, retryCount: 0, triggerSource: "automatic", awbNumber: s.awbNumber,
    });
    expect(JSON.stringify(s)).not.toContain("test-token-not-real");
  });

  it.each([
    ["rejected manifest", reply({ success: false, rmk: "Pincode not serviceable", packages: [] }), /Pincode not serviceable/],
    ["missing AWB", reply({ success: true, packages: [{ status: "Success" }] }), /rejected/],
    ["missing pickup location", reply({ success: false, rmk: "ClientWarehouse matching query does not exist.", packages: [] }), /ClientWarehouse/],
  ])("%s fails the shipment and requests no pickup", async (_name, response, message) => {
    api.create = [response];
    await expect(manifest("O-BAD")).rejects.toThrow(message);
    const s = await load("O-BAD");
    expect(s.shipmentStatus).toBe("FAILED");
    expect(s.manifestRequest.pickup_location).toBe("WH-A");
    expect(s.manifestResponse).toEqual(response.data);
    expect(calls("/fm/request/new/")).toHaveLength(0);
  });

  it("sends Surface when configured and records a different mode in the response", async () => {
    process.env.DELHIVERY_SHIPPING_MODE = "Surface";
    api.create = [reply({ success: true, packages: [{ status: "Success", waybill: "M1", shipping_mode: "Express" }] })];
    const s = await manifest("O-MODE");
    process.env.DELHIVERY_SHIPPING_MODE = "Express";
    expect(manifestBody().shipments[0].shipping_mode).toBe("Surface");
    expect(s).toMatchObject({ shippingModeRequested: "Surface", shippingModeReturned: "Express" });
  });
});

describe("pickup failures", () => {
  it.each([
    ["rejection with HTTP 200", reply({ error: "Wallet balance low" }), "REJECTED", 200, /Wallet balance low/],
    ["missing pickup id", reply({}), "REJECTED", 200, /refused/],
    ["existing open request at Delhivery", reply({ pr_exist: true, message: "Pickup already exists" }), "REJECTED", 200, /already exists/],
    ["400", httpError(400, { rmk: "bad time" }), "REJECTED", 400, /bad time/],
    ["401", httpError(401, { detail: "Invalid token" }), "REJECTED", 401, /Invalid token/],
    ["500", httpError(500, "Server Error"), "UNKNOWN", 500, /Server Error|500/],
    ["timeout", timeout(), "UNKNOWN", null, /timed out/],
  ])("%s keeps the shipment and records the error", async (_name, response, outcome, httpStatus, message) => {
    api.pickup = [response];
    const s = await manifest("O-F");
    expect(s.shipmentStatus).toBe("ORDER_CREATED");
    expect(s.awbNumber).toBeTruthy();
    expect(s.pickupRequestId).toBeUndefined();
    expect(s.pickupStatus).toBe(outcome === "UNKNOWN" ? "UNKNOWN" : "FAILED");
    expect(s.pickupAttempts[0]).toMatchObject({ success: false, outcome });
    expect(s.pickupAttempts[0].httpStatus ?? null).toBe(httpStatus);
    expect(s.pickupAttempts[0].errorMessage).toMatch(message);
    expect(s.timeline.at(-1).description).toBe("Delhivery pickup not yet confirmed");
    expect(calls("/fm/request/new/")).toHaveLength(1); // never blindly re-sent
    expect((await Slot.findById("production:WH-A").lean()).state).toBe("CLOSED");
  });

  it("can be retried from the admin action, appending history", async () => {
    api.pickup = [reply({ error: "Wallet balance low" }), reply({ pickup_id: 777 })];
    await manifest("O-R");
    const result = await requestOrderPickup({ orderId: "O-R" });
    expect(result).toMatchObject({ success: true, shipmentsUpdated: 1 });
    const s = await load("O-R");
    expect(s).toMatchObject({ pickupStatus: "SCHEDULED", pickupRequestId: "777" });
    expect(s.pickupAttempts.map((a) => [a.outcome, a.retryCount, a.triggerSource])).toEqual([
      ["REJECTED", 0, "automatic"],
      ["SCHEDULED", 1, "manual"],
    ]);
  });
});

describe("duplicate prevention", () => {
  it("does not send a second request while one is open, without claiming the parcel is covered", async () => {
    await manifest("O-1");
    const second = await manifest("O-2");
    expect(calls("/fm/request/new/")).toHaveLength(1);
    expect(second.pickupStatus).toBe("AWAITING_CONFIRMATION");
    expect(second.pickupRequestId).toBeUndefined();
    expect(second.pickupAttempts[0].errorMessage).toContain("555");

    const manual = await requestOrderPickup({ orderId: "O-2" });
    expect(manual).toMatchObject({ success: false, statusCode: 409, outcome: "SKIPPED_OPEN_REQUEST" });
    expect((await load("O-1")).pickupStatus).toBe("SCHEDULED");
    expect(calls("/fm/request/new/")).toHaveLength(1);
  });

  it("allows a new request once a parcel was collected, the date passed, or an admin forces it", async () => {
    await manifest("O-1");
    await Shipment.updateOne({ internalOrderId: "O-1" }, { $set: { shipmentStatus: "PICKED_UP" } });
    await manifest("O-2");
    expect(calls("/fm/request/new/")).toHaveLength(2);

    await Slot.updateMany({}, { $set: { pickupDate: "2000-01-01" } });
    await manifest("O-3");
    expect(calls("/fm/request/new/")).toHaveLength(3);

    await requestOrderPickup({ orderId: "O-3", force: true });
    expect(calls("/fm/request/new/")).toHaveLength(4);
  });

  it("sends one request when two arrive together, and treats warehouses independently", async () => {
    await Shipment.create([waiting("A1"), waiting("A2"), waiting("B1", { pickupLocationName: "WH-B" })]);
    const results = await Promise.all(["A1", "A2", "B1"].map((orderId) => requestOrderPickup({ orderId })));
    expect(results.filter((r) => r.success)).toHaveLength(2);
    expect(calls("/fm/request/new/")).toHaveLength(2);
  });
});

describe("manual pickup is for one order", () => {
  const snapshot = async (ids) => JSON.stringify(await Shipment.find({ internalOrderId: { $in: ids } }).sort({ internalOrderId: 1 }).lean());

  it("changes only the named order among several at the same warehouse", async () => {
    await Shipment.create([waiting("W1"), waiting("W2"), waiting("W3")]);
    const before = await snapshot(["W1", "W3"]);
    expect(await requestOrderPickup({ orderId: "W2" })).toMatchObject({ success: true, shipmentsUpdated: 1 });
    expect((await load("W2")).pickupStatus).toBe("SCHEDULED");
    expect(await snapshot(["W1", "W3"])).toBe(before);
    expect(calls("/fm/request/new/")[0].data).toMatchObject({ pickup_location: "WH-A", expected_package_count: 1 });
    expect((await Slot.findById("production:WH-A").lean()).shipmentIds).toHaveLength(1);
  });

  it("schedules an order older than 7 days and leaves newer ones alone", async () => {
    await Shipment.collection.insertOne(waiting("STALE", { createdAt: new Date("2000-01-01"), timeline: [] }));
    await Shipment.create(waiting("NEW"));
    const before = await snapshot(["NEW"]);
    expect((await requestOrderPickup({ orderId: "STALE" })).shipmentsUpdated).toBe(1);
    expect((await load("STALE")).pickupStatus).toBe("SCHEDULED");
    expect(await snapshot(["NEW"])).toBe(before);
  });

  it("keeps earlier history and timeline entries", async () => {
    await Shipment.create(waiting("H", { timeline: [{ status: "ORDER_CREATED", description: "earlier" }], pickupRequestId: "111" }));
    await requestOrderPickup({ orderId: "H" });
    const s = await load("H");
    expect(s.timeline.map((t) => t.description)[0]).toBe("earlier");
    expect(s.timeline).toHaveLength(2);
    expect(s.pickupRequestId).toBe("555");
  });

  it.each([
    ["unknown order", null, {}, 404],
    ["delivered", { shipmentStatus: "DELIVERED" }, {}, 409],
    ["picked up", { shipmentStatus: "PICKED_UP" }, {}, 409],
    ["cancelled shipment", { shipmentStatus: "CANCELLED" }, {}, 409],
    ["Delhivery Local", { awbNumber: "CRN1" }, {}, 409],
    ["no warehouse", { pickupLocationName: undefined }, {}, 409],
    ["staging shipment", { environment: "staging" }, {}, 409],
    ["other warehouse named", {}, { pickupLocation: "WH-B" }, 400],
  ])("refuses %s without calling Delhivery or writing", async (_name, fields, input, statusCode) => {
    if (fields) await Shipment.create(waiting("X", fields));
    const before = await snapshot(["X"]);
    expect(await requestOrderPickup({ orderId: "X", ...input })).toMatchObject({ success: false, statusCode });
    expect(await snapshot(["X"])).toBe(before);
    expect(mockAxios).not.toHaveBeenCalled();
  });

  it.each([[{ status: "cancelled" }], [{ workflowStatus: "CANCELLED" }]])(
    "refuses a cancelled order whose shipment still looks live: %j",
    async (cancelled) => {
      await Shipment.create(waiting("X"));
      mockOrderFindOne.mockReturnValue(orderLookup(cancelled));
      expect(await requestOrderPickup({ orderId: "X" })).toMatchObject({ statusCode: 409 });
      expect(mockAxios).not.toHaveBeenCalled();
    }
  );

  it.each(["sandbox", undefined])("accepts an older record with environment=%s", async (environment) => {
    const raw = waiting("OLD", { environment, timeline: [] });
    if (!environment) delete raw.environment;
    await Shipment.collection.insertOne(raw);
    expect((await requestOrderPickup({ orderId: "OLD" })).success).toBe(true);
  });

  it("does not send again for an order already scheduled", async () => {
    await Shipment.create(waiting("D"));
    await requestOrderPickup({ orderId: "D" });
    const again = await requestOrderPickup({ orderId: "D" });
    expect(again).toMatchObject({ success: false, statusCode: 409 });
    expect(again.errorMessage).toContain("already scheduled");
    expect((await load("D")).pickupAttempts).toHaveLength(1);
    expect(calls("/fm/request/new/")).toHaveLength(1);
  });

  it("sends once when the button is clicked twice at once", async () => {
    await Shipment.create(waiting("D"));
    const results = await Promise.all([requestOrderPickup({ orderId: "D" }), requestOrderPickup({ orderId: "D" })]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(calls("/fm/request/new/")).toHaveLength(1);
    expect((await load("D")).pickupStatus).toBe("SCHEDULED");
  });

  it("records a failed manual request and allows a retry", async () => {
    await Shipment.create(waiting("F"));
    api.pickup = [timeout(), reply({ pickup_id: 888 })];
    expect(await requestOrderPickup({ orderId: "F" })).toMatchObject({ success: false, outcome: "UNKNOWN" });
    expect((await load("F")).pickupStatus).toBe("UNKNOWN");
    expect((await requestOrderPickup({ orderId: "F" })).success).toBe(true);
    expect((await load("F")).pickupAttempts.map((a) => a.outcome)).toEqual(["UNKNOWN", "SCHEDULED"]);
  });

  it("needs force to re-request a pickup cancelled in the Delhivery panel", async () => {
    await Shipment.create(waiting("C"));
    api.pickup = [reply({ pickup_id: 1 }), reply({ pickup_id: 2 })];
    await requestOrderPickup({ orderId: "C" });
    expect((await requestOrderPickup({ orderId: "C" })).statusCode).toBe(409); // the app cannot know
    expect((await requestOrderPickup({ orderId: "C", force: true })).success).toBe(true);
    const s = await load("C");
    expect(s.pickupRequestId).toBe("2");
    expect(s.pickupAttempts.map((a) => a.pickupRequestId)).toEqual(["1", "2"]);
  });

  it("rejects a missing order id, a past date or a bad time without calling Delhivery", async () => {
    await Shipment.create(waiting("V"));
    for (const [input, message] of [
      [{}, /orderId/],
      [{ orderId: { $ne: null } }, /orderId/],
      [{ orderId: "V", date: "2000-01-01" }, /past/],
      [{ orderId: "V", time: "4pm" }, /time/],
      [{ orderId: "V", time: { $gt: "" } }, /time/],
    ]) {
      await expect(requestOrderPickup(input)).rejects.toThrow(message);
    }
    expect(mockAxios).not.toHaveBeenCalled();
  });
});

describe("pickup date in Asia/Kolkata (cut-off 14:00)", () => {
  afterEach(() => jest.useRealTimers());
  const table = [
    ["00:00", "2026-12-10"], ["04:00", "2026-12-10"], ["05:29", "2026-12-10"], ["05:30", "2026-12-10"],
    ["13:59", "2026-12-10"], ["14:00", "2026-12-11"], ["14:01", "2026-12-11"], ["17:00", "2026-12-11"],
    ["23:59", "2026-12-11"],
  ];

  it.each(table)("%s IST picks up on %s", async (time, expected) => {
    const now = new Date(`2026-12-10T${time}:00+05:30`);
    expect(resolvePickupDate(now, 14)).toBe(expected);
    expect(istDateString(now)).toBe("2026-12-10");

    jest.useFakeTimers({ now, doNotFake: ["nextTick", "setImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask"] });
    await createPickupRequest("WH-A");
    expect(calls("/fm/request/new/")[0].data).toMatchObject({ pickup_date: expected, pickup_time: "16:00:00" });
  });

  it("rolls over month and year ends", () => {
    expect(resolvePickupDate(new Date("2026-12-31T15:00:00+05:30"), 14)).toBe("2027-01-01");
  });
});

describe("tracking", () => {
  const scan = (Status) => reply({ ShipmentData: [{ Shipment: { Status: { Status, StatusType: "UD" } } }] });

  it("keeps manifest data, stores tracking apart and follows pickup status", async () => {
    const created = await manifest("O-T");
    api.track = [scan("Not Picked"), scan("In Transit")];

    await trackForwardOrder("O-T");
    let s = await load("O-T");
    expect(s.pickupStatus).toBe("NOT_PICKED");

    await trackForwardOrder("O-T");
    s = await load("O-T");
    expect(s).toMatchObject({ shipmentStatus: "IN_TRANSIT", pickupStatus: "PICKED_UP", awbNumber: created.awbNumber, pickupLocationName: "WH-A" });
    expect(s.manifestRequest).toEqual(created.manifestRequest);
    expect(s.manifestResponse).toEqual(created.manifestResponse);
    expect(s.lastProviderResponse).toEqual(created.lastProviderResponse);
    expect(s.lastTrackingResponse.ShipmentData[0].Shipment.Status.Status).toBe("In Transit");
    expect(s.pickupAttempts).toEqual(created.pickupAttempts);
  });

  it("keeps manifest data on webhook scans", async () => {
    const created = await manifest("O-W");
    await processDelhiveryWebhook({ Shipment: { AWB: created.awbNumber, Status: { Status: "Picked Up", StatusDateTime: "t1" } } });
    const s = await load("O-W");
    expect(s).toMatchObject({ shipmentStatus: "PICKED_UP", pickupStatus: "PICKED_UP" });
    expect(s.manifestResponse).toEqual(created.manifestResponse);
    expect(s.lastProviderResponse).toEqual(created.lastProviderResponse);
  });

  it("leaves historical shipments without pickup information alone", async () => {
    await Shipment.create({ internalOrderId: "OLD", clientOrderId: "OLD", awbNumber: "9", deliveryProvider: "delhivery", providerType: "forward", shipmentStatus: "ORDER_CREATED", orderMongoId: new mongoose.Types.ObjectId() });
    api.track = [scan("Not Picked")];
    await trackForwardOrder("OLD");
    const s = await load("OLD");
    expect(s.pickupStatus).toBeUndefined();
    expect(s.pickupAttempts).toBeUndefined();
    expect(calls("/fm/request/new/")).toHaveLength(0);
  });
});

const waiting = (id, extra = {}) => ({
  internalOrderId: id,
  clientOrderId: id,
  orderMongoId: new mongoose.Types.ObjectId(),
  awbNumber: `AWB-${id}`,
  deliveryProvider: "delhivery",
  providerType: "forward",
  environment: "production",
  pickupLocationName: "WH-A",
  shipmentStatus: "ORDER_CREATED",
  ...extra,
});

describe("staging environment", () => {
  afterEach(() => {
    process.env.DELHIVERY_ENVIRONMENT = "production";
  });

  it.each(["staging", "sandbox"])("DELHIVERY_ENVIRONMENT=%s saves the shipment, apart from production", async (value) => {
    process.env.DELHIVERY_ENVIRONMENT = value;
    const s = await manifest("O-STG");
    expect(s).toMatchObject({ environment: "staging", shipmentStatus: "ORDER_CREATED", pickupStatus: "SCHEDULED" });
    expect(await Slot.findById("staging:WH-A").lean()).toBeTruthy();

    process.env.DELHIVERY_ENVIRONMENT = "production";
    expect(await requestOrderPickup({ orderId: "O-STG" })).toMatchObject({ success: false, statusCode: 409 });
  });
});

describe("safety", () => {
  it("keeps both history entries when two forced requests arrive together", async () => {
    await Shipment.create(waiting("W1"));
    const input = { orderId: "W1", force: true };
    await Promise.all([requestOrderPickup(input), requestOrderPickup(input)]);
    const s = await load("W1");
    expect(s.pickupAttempts).toHaveLength(2);
    expect(s.pickupStatus).toBe("SCHEDULED");
  });

  it("still knows about the open request after a forced request fails", async () => {
    await manifest("O-1");
    api.pickup = [reply({ error: "already open" })];
    await requestOrderPickup({ orderId: "O-1", force: true });
    const second = await manifest("O-2");
    expect(second.pickupStatus).toBe("AWAITING_CONFIRMATION");
    expect(calls("/fm/request/new/")).toHaveLength(2);
  });

  it("does not carry an old pickup status over to a re-manifested order", async () => {
    await manifest("O-1");
    await Shipment.updateOne({ internalOrderId: "O-1" }, { $set: { shipmentStatus: "FAILED" } });
    const again = await manifest("O-1"); // the first request is still open, so none is sent
    expect(again.pickupStatus).toBe("AWAITING_CONFIRMATION");
    expect(again.pickupRequestId).toBeUndefined();
    expect(again.pickupAttempts).toHaveLength(2);
  });

  it("leaves a second order waiting until someone acts", async () => {
    await manifest("O-1");
    await manifest("O-2");
    await Shipment.updateOne({ internalOrderId: "O-1" }, { $set: { shipmentStatus: "PICKED_UP" } });
    api.track = [reply({ ShipmentData: [{ Shipment: { Status: { Status: "Manifested", StatusType: "UD" } } }] })];
    await trackForwardOrder("O-2");
    expect((await load("O-2")).pickupStatus).toBe("AWAITING_CONFIRMATION");
    expect(calls("/fm/request/new/")).toHaveLength(1); // nothing re-sends it

    expect((await requestOrderPickup({ orderId: "O-2" })).success).toBe(true);
    expect((await load("O-2")).pickupStatus).toBe("SCHEDULED");
  });
});

describe("existing shipment records", () => {
  const legacyManifest = { success: true, packages: [{ waybill: "OLD1" }] };

  it.each(["production", "sandbox", undefined])(
    "environment=%s: tracking, scans and re-dispatch never schedule or rewrite them",
    async (environment) => {
      const raw = waiting("OLD", { environment, lastProviderResponse: legacyManifest, timeline: [], createdAt: new Date() });
      if (!environment) delete raw.environment;
      await Shipment.collection.insertOne(raw);
      api.track = [reply({ ShipmentData: [{ Shipment: { Status: { Status: "Not Picked", StatusType: "UD" } } }] })];

      await trackForwardOrder("OLD");
      await processDelhiveryWebhook({ Shipment: { AWB: "AWB-OLD", Status: { Status: "In Transit", StatusDateTime: "t" } } });
      mockOrderFindOne.mockReturnValue({ populate: () => ({ populate: () => ({ populate: async () => order("OLD") }) }) });
      await createForwardOrder("OLD");

      const s = await load("OLD");
      expect(s.shipmentStatus).toBe("IN_TRANSIT");
      expect(s.lastProviderResponse).toEqual(legacyManifest);
      expect(s.pickupStatus).toBeUndefined();
      expect(s.pickupAttempts).toBeUndefined();
      expect(calls("/fm/request/new/")).toHaveLength(0);
      expect(calls("/api/cmu/create.json")).toHaveLength(0);
    }
  );
});

describe("manual pickup endpoint access", () => {
  let app;
  const token = (role, secret = "route-test-secret") => `Bearer ${jwt.sign({ id: "u1", role }, secret)}`;

  beforeAll(async () => {
    process.env.JWT_SECRET = "route-test-secret";
    const { default: router } = await import("../app/routes/delhiveryRoutes.js");
    app = express();
    app.use(express.json());
    app.use("/api/delhivery", router);
  });

  const post = (authorization) => {
    const req = request(app).post("/api/delhivery/pickup-request");
    if (authorization) req.set("Authorization", authorization);
    return req.send({ orderId: "R1" });
  };

  it.each([
    ["no token", undefined, 401],
    ["garbage token", "Bearer abc.def.ghi", 401],
    ["wrong signature", token("admin", "other"), 401],
    ["customer", token("customer"), 403],
    ["seller", token("seller"), 403],
    ["delivery partner", token("delivery"), 403],
  ])("%s is refused without calling Delhivery", async (_name, authorization, status) => {
    expect((await post(authorization)).status).toBe(status);
    expect(mockAxios).not.toHaveBeenCalled();
  });

  it("admin gets 200, then 409 once scheduled, and 400 for an object as order id", async () => {
    await Shipment.create(waiting("R1"));
    const ok = await post(token("admin"));
    expect(ok.status).toBe(200);
    expect(ok.body.result).toMatchObject({ pickup_id: 555, shipmentsUpdated: 1 });
    expect((await post(token("admin"))).status).toBe(409);

    const bad = await request(app)
      .post("/api/delhivery/pickup-request")
      .set("Authorization", token("admin"))
      .send({ orderId: { $ne: null } });
    expect(bad.status).toBe(400);
    expect(calls("/fm/request/new/")).toHaveLength(1);
  });

  it("reports a Delhivery auth failure as 502 so the admin is not logged out", async () => {
    await Shipment.create(waiting("R1"));
    api.pickup = [httpError(401, { detail: "Invalid token" })];
    const res = await post(token("admin"));
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain("test-token-not-real");
    expect((await load("R1")).pickupStatus).toBe("FAILED");
  });
});
