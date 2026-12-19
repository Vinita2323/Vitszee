import { jest, describe, it, expect, beforeAll, beforeEach, afterAll } from "@jest/globals";
import { startMemoryMongo, stopMemoryMongo, prepareCollections, clearAll } from "./helpers/memoryMongo.js";

/** Delhivery Local COD flow against the real models; only the Delhivery HTTP calls are faked. */
let createResult;
let courierCalls = 0;
const sent = [];
jest.unstable_mockModule("../app/services/delhiveryLocal/delhiveryLocalClient.js", () => ({
  extractLocalErrorMessage: (b, f) => f,
  sendDelhiveryLocalRequest: jest.fn(async ({ path, json }) => {
    sent.push({ path, json });
    if (path.includes("/pricing/quote"))
      return { data: { data: { vehicles: [{ type: "2-wheeler", fare: { amount: 90 }, tat: { pickupTat: "900", deliveryTat: "1800" } }] } } };
    if (path.includes("/orders/create")) return createResult();
    return { data: { success: true } };
  }),
}));
jest.unstable_mockModule("../app/services/delhivery/delhiveryClient.js", () => ({
  extractDelhiveryErrorMessage: (b, f) => f,
  sendDelhiveryRequest: jest.fn(async () => {
    courierCalls++;
    return { data: {} };
  }),
}));

Object.assign(process.env, {
  DELHIVERY_LOCAL_ENABLED: "true",
  DELHIVERY_LOCAL_COD_ONLY: "true",
  DELHIVERY_LOCAL_ENVIRONMENT: "staging",
  DELHIVERY_LOCAL_STAGING_CLIENT_ID: "id",
  DELHIVERY_LOCAL_STAGING_CLIENT_SECRET: "secret",
  DELHIVERY_LOCAL_CLIENT_CODE: "code",
  DELHIVERY_LOCAL_WEBHOOK_API_KEY: "hook-key",
});

const mongoose = (await import("mongoose")).default;
const Order = (await import("../app/models/order.js")).default;
const Shipment = (await import("../app/models/shipment.js")).default;
await import("../app/models/seller.js");
await import("../app/models/customer.js");
await import("../app/models/product.js");
await import("../app/models/webhookEventLog.js");
const service = await import("../app/services/delhiveryLocal/delhiveryLocalService.js");
const { processLocalWebhook } = await import("../app/services/delhiveryLocal/delhiveryLocalWebhookService.js");
const { reconcileStaleShipments } = await import("../app/services/delhivery/delhiveryReconciliationService.js");
const routing = await import("../app/services/codRoutingService.js");
const { evaluateLocalEligibility } = await import("../app/services/delhiveryLocal/delhiveryLocalRouting.js");
const { getDelhiveryLocalConfig } = await import("../app/services/delhiveryLocal/delhiveryLocalConfig.js");
const { resolveDeliveryLane } = await import("../app/services/finance/courierPricingService.js");

const ok = (crn) => async () => ({ data: { success: true, data: { success: true, order_id: crn } } });
const sellerId = new mongoose.Types.ObjectId();
const customerId = new mongoose.Types.ObjectId();
const productId = new mongoose.Types.ObjectId();

async function makeOrder(orderId, extra = {}) {
  // Raw insert: only the fields these flows read.
  await Order.collection.insertOne({
    orderId,
    seller: sellerId,
    customer: customerId,
    status: "confirmed",
    workflowStatus: "DELIVERY_SEARCH",
    workflowVersion: 2,
    paymentMode: "COD",
    deliveryMode: "quick",
    address: { name: "C", phone: "9876500000", address: "Satellite, Ahmedabad 380015", city: "Ahmedabad", pincode: "380015" },
    paymentBreakdown: { grandTotal: 250, deliveryFeeCharged: 40 },
    items: [{ product: productId, name: "Item", quantity: 1, price: 250 }],
    ...extra,
  });
}
const shipmentOf = (orderId) => Shipment.findOne({ internalOrderId: orderId }).lean();
const orderOf = (orderId) => Order.findOne({ orderId }).lean();
const hook = (data) => processLocalWebhook(data, { "x-api-key": "hook-key" });

beforeAll(async () => {
  await startMemoryMongo("delhivery-local-cod");
  await prepareCollections();
}, 120000);
afterAll(stopMemoryMongo);
beforeEach(async () => {
  await clearAll();
  await mongoose.model("Seller").collection.insertOne({
    _id: sellerId, shopName: "Shop", phone: "9876543210", address: "New Ranip, Ahmedabad",
    city: "Ahmedabad", state: "Gujarat", pincode: "382470",
    location: { type: "Point", coordinates: [72.5566, 23.0984] },
  });
  await mongoose.model("User").collection.insertOne({ _id: customerId, name: "C", phone: "9876500000" });
  await mongoose.model("Product").collection.insertOne({ _id: productId, name: "Item", price: 250 });
  createResult = ok("CRN1");
  sent.length = 0;
  courierCalls = 0;
});

describe("routing", () => {
  it("sends only in-city COD to Local and never to captains", async () => {
    const seller = { city: "Ahmedabad", pincode: "382470" };
    const address = { city: "Ahmedabad", pincode: "380015" };
    expect((await resolveDeliveryLane({ seller, address, paymentMode: "COD" })).lane).toBe("quick");
    expect((await resolveDeliveryLane({ seller, address, paymentMode: "ONLINE" })).lane).toBe("courier");
    expect(routing.isLocalDispatchAllowed({ paymentMode: "COD" })).toBe(true);
    // A prepaid order whose legacy field still says cash must not be treated as COD.
    expect(routing.isLocalDispatchAllowed({ paymentMode: "ONLINE", payment: { method: "cash" } })).toBe(false);
    expect(await routing.shouldRouteToInternalDelivery("X", { paymentMode: "COD", seller, address })).toBe(false);
  });

  it("treats a map location outside the city as outside, whatever the text says", async () => {
    const config = await getDelhiveryLocalConfig();
    const seller = { city: "Ahmedabad" };
    const address = { address: "Ahmedabad Highway, Mehsana", location: { lat: 23.6, lng: 72.37 } };
    expect(evaluateLocalEligibility({ seller, address, config }).eligible).toBe(false);
    const unset = { address: "Satellite, Ahmedabad", location: { lat: 0, lng: 0 } };
    expect(evaluateLocalEligibility({ seller, address: unset, config }).eligible).toBe(true);
  });
});

describe("booking", () => {
  it("books with a drop OTP and stores the Delhivery fare and time", async () => {
    await makeOrder("O1");
    await service.createLocalOrder("O1");
    const body = sent.find((c) => c.path.includes("/create")).json;
    expect(body.paymentType).toBe("COD");
    expect(body.dropDetails.otpValue).toMatch(/^\d{4}$/);
    expect(body.dropOtpConfig).toEqual({ otpEnable: true, otpType: "CLIENT_GENERATED", otpValue: body.dropDetails.otpValue });
    const s = await shipmentOf("O1");
    expect(s.deliveryOtp).toBe(body.dropDetails.otpValue);
    expect(s.serviceabilityDetails.quote.fare).toBe(90);
    expect(s.serviceabilityDetails.estimatedDeliveryTime).toBeTruthy();
    expect((await orderOf("O1")).awbNumber).toBe("CRN1");
  });

  it("refuses prepaid and cancelled orders", async () => {
    await makeOrder("P", { paymentMode: "ONLINE" });
    await makeOrder("C", { status: "cancelled", workflowStatus: "CANCELLED" });
    await expect(service.createLocalOrder("P")).rejects.toThrow(/Cash on Delivery/);
    await expect(service.createLocalOrder("C")).rejects.toThrow(/not waiting/);
    expect(sent).toHaveLength(0);
  });

  it("does not book again after an unanswered request unless an admin confirms", async () => {
    await makeOrder("O1");
    createResult = async () => { throw Object.assign(new Error("timeout"), { code: "DELHIVERY_LOCAL_TIMEOUT" }); };
    await expect(service.createLocalOrder("O1")).rejects.toThrow();
    expect((await shipmentOf("O1")).bookingUncertain).toBe(true);
    await expect(service.createLocalOrder("O1")).rejects.toThrow(/did not confirm/);
    createResult = ok("CRN2");
    await service.createLocalOrder("O1", { rebook: true });
    expect((await shipmentOf("O1")).awbNumber).toBe("CRN2");
  });

  it("adopts the booking when its webhook arrives after a timeout", async () => {
    await makeOrder("O1");
    createResult = async () => { throw Object.assign(new Error("timeout"), { code: "DELHIVERY_LOCAL_TIMEOUT" }); };
    await expect(service.createLocalOrder("O1")).rejects.toThrow();
    await hook({ orderId: "CRNLATE", clientReferenceOrderId: "O1", fulfilmentStatus: "agent_assigned", status: "assigned" });
    expect((await shipmentOf("O1")).shipmentStatus).toBe("RIDER_ASSIGNED");
    expect((await orderOf("O1")).awbNumber).toBe("CRNLATE");
  });
});

describe("status updates", () => {
  it("holds the order when Delhivery cancels, and lets an admin see and rebook it", async () => {
    await makeOrder("O1");
    await service.createLocalOrder("O1");
    await hook({ orderId: "CRN1", fulfilmentStatus: "cancelled", status: "cancelled" });
    const order = await orderOf("O1");
    expect(order.status).toBe("confirmed");
    expect(order.deliveryFailureReason).toMatch(/Admin action needed/);
    expect((await service.getLocalAdminOverview()).needsAction.map((r) => r.internalOrderId)).toEqual(["O1"]);

    createResult = ok("CRN2");
    await service.createLocalOrder("O1", { rebook: true });
    // A late message about the old booking must not touch the new one.
    await hook({ orderId: "CRN1", clientReferenceOrderId: "O1", fulfilmentStatus: "cancelled", orderTimings: { orderCancellationTime: 5 } });
    expect((await shipmentOf("O1")).shipmentStatus).toBe("ORDER_CREATED");
    expect((await service.getLocalAdminOverview()).needsAction).toHaveLength(0);
  });

  it("does not hold an order that we cancelled ourselves", async () => {
    await makeOrder("O1");
    await service.createLocalOrder("O1");
    await service.cancelLocalOrder("O1");
    await hook({ orderId: "CRN1", fulfilmentStatus: "cancelled", status: "cancelled" });
    expect((await orderOf("O1")).deliveryFailureReason).toBeFalsy();
  });

  it("records COD owed once on delivery and lets an admin mark it received", async () => {
    await makeOrder("O1");
    await service.createLocalOrder("O1");
    const delivered = { orderId: "CRN1", fulfilmentStatus: "order_delivered", status: "delivered", orderTimings: { orderDeliveredTime: 7 } };
    await hook(delivered);
    await hook(delivered);
    let overview = await service.getLocalAdminOverview();
    expect(overview.totals).toEqual({ pending: 250, received: 0 });
    await service.markLocalCodReceived("O1", { reference: "UTR1", receivedBy: "admin" });
    overview = await service.getLocalAdminOverview();
    expect(overview.totals).toEqual({ pending: 0, received: 250 });
    await expect(service.markLocalCodReceived("O1")).rejects.toThrow(/No pending COD/);
  });

  it("retries a webhook that failed the first time", async () => {
    const event = { orderId: "CRN1", clientReferenceOrderId: "O1", fulfilmentStatus: "agent_assigned", orderTimings: { orderAcceptedTime: 3 } };
    expect((await hook(event)).success).toBe(false); // arrives before the shipment exists
    await makeOrder("O1");
    await service.createLocalOrder("O1");
    expect((await hook(event)).success).toBe(true);
    expect((await hook(event)).duplicate).toBe(true);
  });

  it("polls quiet Local orders, and the courier checker leaves them alone", async () => {
    await makeOrder("O1");
    await service.createLocalOrder("O1");
    await Shipment.updateOne({ internalOrderId: "O1" }, { $set: { lastProviderSyncAt: new Date(0) } });
    process.env.DELHIVERY_FORWARD_ENABLED = "true";
    courierCalls = 0; // booking itself looks up the pincode on the courier API
    expect((await reconcileStaleShipments()).total ?? 0).toBe(0);
    expect(courierCalls).toBe(0);
    expect((await service.reconcileStaleLocalShipments()).total).toBe(1);
  });
});
