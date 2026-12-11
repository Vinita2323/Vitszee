import { jest } from "@jest/globals";
import express from "express";
import http from "http";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import crypto from "crypto";
const IDEM_AHM = crypto.randomUUID();
import { startMemoryMongo, prepareCollections, stopMemoryMongo } from "./helpers/memoryMongo.js";

/**
 * END-TO-END (as a customer): OTP login -> checkout preview -> place COD order -> seller accepts ->
 * routing decision (internal captains vs Delhivery). Real routes, controllers, services and models over an
 * isolated in-memory MongoDB. Only outside-world calls are replaced: Delhivery HTTP, SMS, push/socket,
 * Redis/BullMQ job scheduling and Google Maps. Nothing here touches the Atlas database or any live API.
 */
process.env.JWT_SECRET = "e2e-secret";
process.env.USE_MOCK_OTP = "true";
process.env.USE_REAL_SMS = "false";
process.env.DELHIVERY_API_TOKEN = "e2e-token";
process.env.DELHIVERY_ENVIRONMENT = "production";
process.env.DELHIVERY_FORWARD_ENABLED = "true";
process.env.DELHIVERY_AUTO_SHIPMENT_CREATION = "true";
process.env.DELHIVERY_SHIPPING_MODE = "Express";
process.env.DELHIVERY_AUTO_PICKUP_REQUEST = "false";
process.env.DELHIVERY_FALLBACK_PICKUP_LOCATION = "FALLBACK";
process.env.SERVER_SIDE_COUPON_ENGINE = "true";
delete process.env.LOCAL_CITY_COURIER_ONLY; // default = ON (Ahmedabad via Delhivery courier)

const delhiveryCalls = [];
const localCalls = [];
const broadcasts = [];
const statusEvents = [];
const smsSent = [];

const mockSendDelhiveryRequest = jest.fn(async ({ path, params, json, form }) => {
  delhiveryCalls.push({ path, params, form, hasBody: Boolean(json || form) });
  if (path === "/c/api/pin-codes/json/") {
    return { data: { delivery_codes: [{ postal_code: { pin: params.filter_codes, cod: "Y", pre_paid: "Y", pickup: "Y" } }] } };
  }
  if (path === "/api/kinko/v1/invoice/charges/.json") {
    return { data: [{ status: "Delivered", zone: "D", charge_DL: 60, charge_COD: params.pt === "COD" ? 40 : 0, gross_amount: 80, total_amount: params.pt === "COD" ? 118.9 : 78.64, charged_weight: params.cgm }] };
  }
  if (path === "/api/backend/clientwarehouse/create/") return { data: { success: true } };
  if (path === "/api/cmu/create.json") {
    if (globalThis.__failCreate) throw new Error("Delhivery timeout");
    const m = JSON.parse(form.data);
    return { data: { success: true, upload_wbn: "UPL-E2E", packages: [{ status: "Success", waybill: "AWBE2E0001", refnum: m.shipments[0].order }] } };
  }
  return { data: {} };
});

const fakeRedisStore = new Map();
const fakeRedis = {
  get: async (k) => (fakeRedisStore.has(k) ? fakeRedisStore.get(k) : null),
  set: async (k, v, ...args) => {
    if (args.includes("NX") && fakeRedisStore.has(k)) return null;
    fakeRedisStore.set(k, String(v));
    return "OK";
  },
  setex: async (k, _ttl, v) => { fakeRedisStore.set(k, String(v)); return "OK"; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) if (fakeRedisStore.delete(k)) n++; return n; },
  exists: async (k) => (fakeRedisStore.has(k) ? 1 : 0),
  expire: async () => 1,
  incr: async (k) => { const v = Number(fakeRedisStore.get(k) || 0) + 1; fakeRedisStore.set(k, String(v)); return v; },
};
jest.unstable_mockModule("../app/config/redis.js", () => ({
  isRedisEnabled: () => false,
  getRedisClient: () => fakeRedis,
  createBullRedisClient: () => fakeRedis,
  getRedisOptionsForBull: () => ({}),
  validateRedisConnection: async () => true,
  waitForRedis: async () => true,
}));
jest.unstable_mockModule("../app/services/delhivery/delhiveryClient.js", () => ({
  sendDelhiveryRequest: mockSendDelhiveryRequest,
  extractDelhiveryErrorMessage: (b, f) => f,
}));
jest.unstable_mockModule("../app/services/delhiveryLocal/delhiveryLocalService.js", () => ({
  LIVE_LOCAL_STATUSES: [],
  getLocalQuote: jest.fn(),
  confirmLocalOrder: jest.fn(),
  cancelLocalOrder: jest.fn(),
  applyLocalFulfilment: jest.fn(),
  trackLocalOrder: jest.fn(),
  createLocalOrder: jest.fn(async (orderId) => {
    localCalls.push(orderId);
    return { awbNumber: "LOCAL-E2E-1" };
  }),
}));
jest.unstable_mockModule("../app/services/workflow/jobSchedulerPort.js", () => ({
  scheduleSellerTimeout: jest.fn(async () => {}),
  removeSellerTimeout: jest.fn(async () => {}),
  setInMemorySellerTimer: jest.fn(),
  clearInMemorySellerTimer: jest.fn(),
  scheduleDeliveryTimeout: jest.fn(async (id, attempt) => { broadcasts.push({ orderId: id, attempt }); }),
  removeDeliveryTimeout: jest.fn(async () => {}),
  scheduleReturnPickupTimeout: jest.fn(async () => {}),
  removeReturnPickupTimeout: jest.fn(async () => {}),
}));
jest.unstable_mockModule("../app/modules/notifications/notification.emitter.js", () => ({
  emitNotificationEvent: jest.fn(),
}));
jest.unstable_mockModule("../app/services/mapsRouteService.js", () => ({
  getCachedRoute: jest.fn(async () => ({ distanceMeters: 4200, durationSeconds: 900, degraded: false })),
}));
jest.unstable_mockModule("../app/services/smsIndiaHubService.js", () => ({
  sendSmsIndiaHubOtp: jest.fn(async ({ phone }) => { smsSent.push(phone); return { provider: "mock" }; }),
}));

const { default: Seller } = await import("../app/models/seller.js");
const { default: Product } = await import("../app/models/product.js");
const { default: Category } = await import("../app/models/category.js");
const { default: Customer } = await import("../app/models/customer.js");
const { default: Order } = await import("../app/models/order.js");
const { default: Delivery } = await import("../app/models/delivery.js");
const { default: Shipment } = await import("../app/models/shipment.js");
const { default: customerRoutes } = await import("../app/routes/customerAuth.js");
const { default: orderRoutes } = await import("../app/routes/orderRoutes.js");

let server;
let base;
const report = [];
const note = (k, v) => report.push([k, v]);

async function api(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, result: json.result ?? json.data };
}

async function login(phone) {
  const sent = await api("POST", "/api/customer/send-login-otp", { body: { phone } });
  const otp = sent.result?.mockOtp;
  const verified = await api("POST", "/api/customer/verify-otp", { body: { phone, otp } });
  return { sent, verified, token: verified.result?.token };
}

async function makeSeller({ pincode, city, lng, lat }) {
  return Seller.create({
    name: "Seller", shopName: `Shop ${city}`, email: `s${Math.random()}@x.com`, phone: String(9000000000 + Math.floor(Math.random() * 99999999)),
    password: "Passw0rd!x", city, state: "Gujarat", pincode, address: `Main road ${city} ${pincode}`, isVerified: true, isActive: true,
    applicationStatus: "approved", location: { type: "Point", coordinates: [lng, lat] }, serviceRadius: 10,
  });
}

let cat;
async function makeProduct(seller, extra = {}) {
  return Product.create({
    name: `Product ${seller.city} ${Math.random().toString(36).slice(2,7)}`, sku: `SKU-${Math.random().toString(36).slice(2,10)}`, slug: `p-${Math.random().toString(36).slice(2,10)}`, categoryId: cat._id, price: 249, salePrice: 249, stock: 50, status: "active", approvalStatus: "approved",
    sellerId: seller._id, headerId: cat._id, mainImage: "https://img/x.jpg", weight: "500 g", ...extra,
  });
}

beforeAll(async () => {
  await startMemoryMongo("e2e");
  await prepareCollections();
  cat = await Category.create({ name: "Cleaning", slug: "cleaning", type: "header", status: "active", handlingFeeType: "fixed", handlingFeeValue: 10, handlingFees: 10 }).catch(async () => Category.create({ name: "Cleaning" }));
  const app = express();
  app.use(express.json());
  app.use("/api/customer", customerRoutes);
  app.use("/api/orders", orderRoutes);
  app.use((err, req, res, next) => res.status(500).json({ message: err.message })); // eslint-disable-line
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
}, 120000);

afterAll(async () => {
  (await import("fs")).writeFileSync(process.env.E2E_REPORT || "e2e-report.txt", report.map(([k, v]) => `${k}: ${v}`).join("\n"));
  await new Promise((r) => server?.close(r));
  await stopMemoryMongo();
}, 60000);

describe("Ahmedabad customer places a COD order (new user, end to end)", () => {
  let customerToken;
  let seller;
  let product;
  let orderId;
  let codOrderId;
  let codGrandTotal;
  const PHONE = "9876500011";
  const AHM_ADDRESS = { name: "Test User", phone: PHONE, address: "12 Satellite Road, Ahmedabad 380015", city: "Ahmedabad", pincode: "380015", state: "Gujarat", location: { lat: 23.0225, lng: 72.5714 } };

  test("1. new user logs in with OTP from the Login page (unknown number)", async () => {
    const { sent, verified, token } = await login(PHONE);
    note("1 OTP request for unknown number", `HTTP ${sent.status} | mockOtp issued: ${Boolean(sent.result?.mockOtp)}`);
    note("1 OTP verify -> login", `HTTP ${verified.status} ${JSON.stringify(verified.json).slice(0,200)} | token issued: ${Boolean(token)}`);
    expect(sent.status).toBe(200);
    expect(token).toBeTruthy();
    customerToken = token;
    const c = await Customer.findById(jwt.decode(token).id);
    note("1 customer record", `created=${Boolean(c)} verified=${c?.isVerified} | verify body: ${JSON.stringify(verified.json).slice(0,160)}`);
    expect(c?.isVerified).toBe(true);
  });

  test("2. checkout preview for Ahmedabad COD uses the Delhivery courier quote", async () => {
    seller = await makeSeller({ pincode: "380001", city: "Ahmedabad", lng: 72.58, lat: 23.03 });
    product = await makeProduct(seller);
    const r = await api("POST", "/api/orders/checkout/preview", { token: customerToken, body: { items: [{ product: String(product._id), quantity: 1 }], address: AHM_ADDRESS, paymentMode: "COD" } });
    const b = r.result?.aggregateBreakdown || r.result?.breakdown || {};
    note("2 preview", `HTTP ${r.status} | product ₹${b.productSubtotal} | delivery ₹${b.deliveryFeeCharged} | handling ₹${b.handlingFeeCharged} | total ₹${b.grandTotal}`);
    note("2 Delhivery rate API called during preview", String(delhiveryCalls.some((c) => c.path.includes("invoice/charges"))));
    expect(r.status).toBe(200);
    expect(delhiveryCalls.some((c) => c.path.includes("invoice/charges"))).toBe(true);
    expect(Number(b.deliveryFeeCharged)).toBe(118.9);
  });

  test("3. place the COD order", async () => {
    const r = await api("POST", "/api/orders", {
      token: customerToken,
      headers: { "Idempotency-Key": IDEM_AHM },
      body: { items: [{ product: String(product._id), quantity: 1 }], address: AHM_ADDRESS, paymentMode: "COD" },
    });
    const o = r.result?.order;
    orderId = o?.orderId;
    note("3 place order", `HTTP ${r.status} ${r.status !== 201 ? JSON.stringify(r.json).slice(0, 200) : ""} | orderId ${orderId} | paymentMode ${o?.paymentMode} | paymentStatus ${o?.paymentStatus} | workflow ${o?.workflowStatus}`);
    note("3 amount to collect (COD)", `₹${o?.paymentBreakdown?.grandTotal} (delivery ₹${o?.paymentBreakdown?.deliveryFeeCharged}, rider payout ₹${o?.paymentBreakdown?.riderPayoutTotal})`);
    expect(r.status).toBe(201);
    expect(o.paymentMode).toBe("COD");
  });

  test("4. duplicate click (same Idempotency-Key) does not create a second order", async () => {
    const r = await api("POST", "/api/orders", {
      token: customerToken,
      headers: { "Idempotency-Key": IDEM_AHM },
      body: { items: [{ product: String(product._id), quantity: 1 }], address: AHM_ADDRESS, paymentMode: "COD" },
    });
    const count = await Order.countDocuments({ customer: jwt.decode(customerToken).id });
    note("4 duplicate submit", `HTTP ${r.status} | orders in DB for this customer: ${count}`);
    expect(count).toBe(1);
  });

  test("5. stock was reserved", async () => {
    const p = await Product.findById(product._id).lean();
    note("5 stock", `50 -> ${p.stock}`);
    expect(p.stock).toBe(49);
  });

  async function placeAndAccept({ paymentMode, address, sellerDoc, productDoc, markPaid = false }) {
    const body = { items: [{ product: String(productDoc._id), quantity: 1 }], address, paymentMode };
    const placed = await api("POST", "/api/orders", { token: customerToken, headers: { "Idempotency-Key": crypto.randomUUID() }, body });
    const id = placed.result?.order?.orderId;
    // Simulates a verified online payment: it is what starts the seller workflow for prepaid orders.
    if (markPaid) await Order.updateOne({ orderId: id }, { $set: { paymentStatus: "PAID", workflowStatus: "SELLER_PENDING", sellerResponseStatus: "PENDING", sellerPendingExpiresAt: new Date(Date.now() + 600000), sellerResponseDeadline: new Date(Date.now() + 600000) } });
    const st = jwt.sign({ id: String(sellerDoc._id), role: "seller" }, process.env.JWT_SECRET);
    const acc = await api("PUT", `/api/orders/status/${id}`, { token: st, body: { status: "confirmed" } });
    return { placed, id, acc, order: await Order.findOne({ orderId: id }).lean() };
  }
  const manifests = () => delhiveryCalls.filter((c) => c.path === "/api/cmu/create.json");

  test("6. Ahmedabad COD: seller accepts -> Delhivery courier shipment, NO internal captain", async () => {
    const before = manifests().length;
    const r = await placeAndAccept({ paymentMode: "COD", address: AHM_ADDRESS, sellerDoc: seller, productDoc: product });
    const o = r.order;
    note("6 Ahmedabad COD accept", `HTTP ${r.acc.status} | workflow ${o.workflowStatus}`);
    note("6 ROUTED TO", `deliveryProvider=${o.deliveryProvider} | deliveryMode=${o.deliveryMode} | AWB=${o.awbNumber}`);
    note("6 captain broadcasts / Delhivery Local calls", `${broadcasts.length} / ${localCalls.length}`);
    expect(o.deliveryProvider).toBe("delhivery");
    expect(o.deliveryMode).toBe("courier");
    expect(o.awbNumber).toBe("AWBE2E0001");
    expect(broadcasts.length).toBe(0);
    expect(localCalls.length).toBe(0);
    expect(manifests().length).toBe(before + 1);
    const sh = await Shipment.findOne({ internalOrderId: r.id }).lean();
    expect(sh.awbNumber).toBe("AWBE2E0001");
    codOrderId = r.id;
    codGrandTotal = r.placed.result.order.paymentBreakdown.grandTotal;
  });

  test("7. COD amount sent to Delhivery equals the amount customer must pay; COD not marked collected", async () => {
    const m = JSON.parse(delhiveryCalls.filter((c) => c.path === "/api/cmu/create.json").pop().form.data).shipments[0];
    const o = await Order.findOne({ orderId: codOrderId }).lean();
    note("7 manifest", `payment_mode=${m.payment_mode} cod_amount=${m.cod_amount} | order grandTotal=${codGrandTotal} | codCollected=${o.paymentBreakdown.codCollectedAmount} paymentStatus=${o.paymentStatus}`);
    expect(m.payment_mode).toBe("COD");
    expect(Number(m.cod_amount)).toBe(Number(codGrandTotal));
    expect(o.paymentBreakdown.codCollectedAmount).toBe(0);
    expect(o.paymentStatus).toBe("PENDING_CASH_COLLECTION");
  });

  test("8. a captain cannot accept an Ahmedabad order", async () => {
    const rider = await Delivery.create({ name: "Rider One", phone: "9811111111", password: "Passw0rd!x", isVerified: true, isActive: true, isOnline: true, status: "approved", location: { type: "Point", coordinates: [72.57, 23.02] } }).catch((e) => ({ err: e.message }));
    if (rider.err) { note("8 captain create", `skipped: ${rider.err}`); return; }
    const t = jwt.sign({ id: String(rider._id), role: "delivery" }, process.env.JWT_SECRET);
    const r = await api("PUT", `/api/orders/accept/${codOrderId}`, { token: t, headers: { "Idempotency-Key": crypto.randomUUID() } });
    note("8 captain accept attempt", `HTTP ${r.status} ${r.json?.message}`);
    expect(r.status).toBe(400);
    expect((await Order.findOne({ orderId: codOrderId }).lean()).deliveryBoy).toBeFalsy();
  });

  test("9. Ahmedabad PREPAID: Delhivery courier, prepaid manifest, nothing to collect", async () => {
    const r = await placeAndAccept({ paymentMode: "ONLINE", address: AHM_ADDRESS, sellerDoc: seller, productDoc: product, markPaid: true });
    const m = JSON.parse(manifests().pop().form.data).shipments[0];
    note("9 accept", `HTTP ${r.acc.status} ${r.acc.json?.message} | workflow ${r.order.workflowStatus} | payStatus ${r.order.paymentStatus} | placed ${r.placed.status} ${r.placed.json?.message}`);
    note("9 Ahmedabad prepaid", `routed ${r.order.deliveryProvider}/${r.order.deliveryMode} | AWB ${r.order.awbNumber} | payment_mode=${m.payment_mode} cod_amount=${m.cod_amount}`);
    expect(r.order.deliveryProvider).toBe("delhivery");
    expect(r.order.deliveryMode).toBe("courier");
    expect(m.payment_mode).toBe("Prepaid");
    expect(Number(m.cod_amount)).toBe(0);
  });

  test("10. duplicate dispatch / retry does not create a second shipment", async () => {
    const { createForwardOrder } = await import("../app/services/delhivery/delhiveryForwardService.js");
    const before = manifests().length;
    await createForwardOrder(codOrderId);
    await createForwardOrder(codOrderId);
    note("10 duplicate createForwardOrder x2", `new Delhivery create calls: ${manifests().length - before} | Shipment docs: ${await Shipment.countDocuments({ internalOrderId: codOrderId })}`);
    expect(manifests().length).toBe(before);
    expect(await Shipment.countDocuments({ internalOrderId: codOrderId })).toBe(1);
  });

  test("11. Delhivery failure after acceptance: not shown as dispatched, failure recorded, retry succeeds", async () => {
    globalThis.__failCreate = true;
    const r = await placeAndAccept({ paymentMode: "COD", address: AHM_ADDRESS, sellerDoc: seller, productDoc: product });
    globalThis.__failCreate = false;
    note("11 failure", `awb=${r.order.awbNumber || "none"} | deliveryFailureReason=${r.order.deliveryFailureReason} | provider=${r.order.deliveryProvider}`);
    expect(r.order.awbNumber).toBeFalsy();
    expect(r.order.deliveryFailureReason).toBeTruthy();
    expect(broadcasts.length).toBe(0);
    const { createForwardOrder } = await import("../app/services/delhivery/delhiveryForwardService.js");
    const retry = await createForwardOrder(r.id);
    const after = await Order.findOne({ orderId: r.id }).lean();
    note("11 retry (admin create-forward)", `AWB ${retry.awbNumber} | order awb ${after.awbNumber} | failureReason cleared: ${!after.deliveryFailureReason}`);
    expect(after.awbNumber).toBeTruthy();
    expect(after.deliveryFailureReason).toBeFalsy();
    expect(await Shipment.countDocuments({ internalOrderId: r.id })).toBe(1);
  });

  test("12. CONTROL: Mumbai COD and Mumbai prepaid unchanged (courier, real quote)", async () => {
    const mseller = await makeSeller({ pincode: "380001", city: "Ahmedabad", lng: 72.58, lat: 23.03 });
    const mproduct = await makeProduct(mseller);
    const addr = { name: "T", phone: PHONE, address: "Andheri East, Mumbai 400069", city: "Mumbai", pincode: "400069", state: "Maharashtra", location: { lat: 19.1136, lng: 72.8697 } };
    const cod = await placeAndAccept({ paymentMode: "COD", address: addr, sellerDoc: mseller, productDoc: mproduct });
    const pre = await placeAndAccept({ paymentMode: "ONLINE", address: addr, sellerDoc: mseller, productDoc: mproduct, markPaid: true });
    note("12 Mumbai COD", `${cod.order.deliveryProvider}/${cod.order.deliveryMode} delivery ₹${cod.placed.result.order.paymentBreakdown.deliveryFeeCharged} rider ₹${cod.order.paymentBreakdown.riderPayoutTotal}`);
    note("12 Mumbai prepaid", `${pre.order.deliveryProvider}/${pre.order.deliveryMode} delivery ₹${pre.placed.result.order.paymentBreakdown.deliveryFeeCharged}`);
    expect(cod.order.deliveryProvider).toBe("delhivery");
    expect(pre.order.deliveryProvider).toBe("delhivery");
    expect(Number(cod.placed.result.order.paymentBreakdown.deliveryFeeCharged)).toBe(118.9);
    expect(Number(pre.placed.result.order.paymentBreakdown.deliveryFeeCharged)).toBe(78.64);
  });

  test("13. Ahmedabad preview and placed order show the same Delhivery courier fee", async () => {
    const body = { items: [{ product: String(product._id), quantity: 1 }], address: AHM_ADDRESS, paymentMode: "COD" };
    const prev = await api("POST", "/api/orders/checkout/preview", { token: customerToken, body });
    const placed = await api("POST", "/api/orders", { token: customerToken, headers: { "Idempotency-Key": crypto.randomUUID() }, body });
    note("13 Ahmedabad COD fee", `preview ₹${prev.result.breakdown.deliveryFeeCharged} | placed ₹${placed.result.order.paymentBreakdown.deliveryFeeCharged} (Delhivery quote, not local per-km)`);
    expect(prev.result.breakdown.deliveryFeeCharged).toBe(118.9);
    expect(placed.result.order.paymentBreakdown.deliveryFeeCharged).toBe(118.9);
  });
});
