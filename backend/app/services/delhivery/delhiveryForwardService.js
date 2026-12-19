import Shipment from "../../models/shipment.js";
import Order from "../../models/order.js";
import logger from "../logger.js";
import { getDelhiveryConfig } from "./delhiveryConfig.js";
import { sendDelhiveryRequest, extractDelhiveryErrorMessage } from "./delhiveryClient.js";
import { mapDelhiveryStatus, isValidForwardStatusTransition } from "./delhiveryStatusMapper.js";
import { syncOrderWithShipmentStatus } from "./delhiveryOrderSync.js";
import { ensureSellerPickupLocation, resolveSellerPickupDetails } from "./delhiveryWarehouseService.js";
import {
  DelhiveryServiceabilityError,
  DelhiveryOrderCreationFailedError,
  DelhiveryCancellationFailedError,
  DelhiveryTrackingFailedError,
  DelhiveryInvalidRequestError,
} from "./delhiveryErrors.js";
import { schedulePickup, applyPickupStatus } from "./delhiveryPickupService.js";
import { emitOrderStatusUpdate } from "../orderSocketEmitter.js";
import { cityStateFromPostal } from "./delhiveryPincode.js";
import { isLocalAwb } from "../delhiveryLocal/delhiveryLocalStatusMapper.js";

// Shipment states that mean a real, live shipment exists at Delhivery.
export const LIVE_FORWARD_STATUSES = [
  "ORDER_CREATED",
  "DISPATCH_READY",
  "RIDER_ASSIGNED",
  "RIDER_ARRIVED",
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
];

// Delhivery rejects these characters anywhere in the payload.
function clean(value, maxLength = 250) {
  return String(value ?? "")
    .replace(/[&#%;\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

/**
 * Looks up one pincode in Delhivery's serviceability list.
 * Response: { delivery_codes: [ { postal_code: { pin, cod, pre_paid, pickup, ... } } ] }
 */
export async function getPincodeServiceability(pincode) {
  const response = await sendDelhiveryRequest({
    method: "GET",
    path: "/c/api/pin-codes/json/",
    params: { filter_codes: String(pincode).trim() },
  });
  const entries = response.data?.delivery_codes || [];
  const postal = entries[0]?.postal_code;
  return postal || null;
}

/**
 * Checks that Delhivery can pick up at the seller and deliver to the customer.
 * Returns { serviceable, reason, data } and never throws, so callers can record the reason.
 */
export async function checkForwardServiceability({ pickupPincode, deliveryPincode, isCod = false }) {
  const pickup = String(pickupPincode || "").trim();
  const delivery = String(deliveryPincode || "").trim();

  try {
    const [pickupInfo, deliveryInfo] = await Promise.all([
      getPincodeServiceability(pickup),
      getPincodeServiceability(delivery),
    ]);

    if (!pickupInfo) {
      return { serviceable: false, reason: `Delhivery does not operate in pickup pincode ${pickup}`, data: null };
    }
    if (String(pickupInfo.pickup || "").toUpperCase() !== "Y") {
      return { serviceable: false, reason: `Delhivery cannot pick up from pincode ${pickup}`, data: { pickupInfo } };
    }
    if (!deliveryInfo) {
      return { serviceable: false, reason: `Delhivery does not deliver to pincode ${delivery}`, data: null };
    }

    const flag = isCod ? deliveryInfo.cod : deliveryInfo.pre_paid;
    if (String(flag || "").toUpperCase() !== "Y") {
      return {
        serviceable: false,
        reason: `Delhivery does not accept ${isCod ? "COD" : "prepaid"} deliveries to pincode ${delivery}`,
        data: { deliveryInfo },
      };
    }

    return { serviceable: true, reason: null, data: { pickupInfo, deliveryInfo } };
  } catch (err) {
    logger.warn("[Delhivery] Serviceability check failed", { error: err.message });
    return { serviceable: false, reason: err.message || "Delhivery serviceability check failed.", data: err.details || null };
  }
}

/**
 * Fetches the real Delhivery forward shipping quote (existing invoice-charges endpoint).
 * Pass-through: returns Delhivery's total_amount untouched. Throws on any failure; callers must
 * not invent a fallback fee.
 */
export async function getForwardRateQuote({
  pickupPincode,
  deliveryPincode,
  weightGrams,
  paymentType = "Pre-paid",
  codAmount = 0,
  shippingMode,
}) {
  const config = await getDelhiveryConfig();
  const mode = String(shippingMode || config.shippingMode || "Surface").toLowerCase().startsWith("e") ? "E" : "S";
  const isCod = String(paymentType).toUpperCase() === "COD";
  const response = await sendDelhiveryRequest({
    method: "GET",
    path: "/api/kinko/v1/invoice/charges/.json",
    params: {
      md: mode,
      ss: "Delivered",
      d_pin: String(deliveryPincode).trim(),
      o_pin: String(pickupPincode).trim(),
      cgm: Math.max(1, Math.round(Number(weightGrams) || 0)),
      pt: isCod ? "COD" : "Pre-paid",
      cod: isCod ? Math.max(0, Math.round(Number(codAmount) || 0)) : 0,
    },
  });
  const body = Array.isArray(response.data) ? response.data[0] : response.data;
  const total = Number(body?.total_amount);
  if (!body || !Number.isFinite(total) || total <= 0) {
    throw new DelhiveryInvalidRequestError("Delhivery returned an invalid shipping rate.", { status: body?.status });
  }
  return {
    provider: "delhivery",
    amount: Math.round(total * 100) / 100,
    shippingMode: mode === "E" ? "Express" : "Surface",
    paymentType: isCod ? "COD" : "Pre-paid",
    zone: body.zone || null,
    chargedWeight: Number(body.charged_weight) || null,
    breakdown: {
      chargeDL: Number(body.charge_DL) || 0,
      chargeCOD: Number(body.charge_COD) || 0,
      grossAmount: Number(body.gross_amount) || 0,
      totalAmount: total,
    },
  };
}

/**
 * Reads the customer delivery address off the order, validated the way Delhivery needs it.
 */
function resolveDropDetails(order) {
  const address = order.address || {};
  const customer = order.customer || {};

  const phone = String(address.phone || customer.phone || "").replace(/[^0-9]/g, "").slice(-10);
  if (phone.length !== 10) {
    throw new DelhiveryInvalidRequestError("Customer phone number is missing or invalid (must be 10 digits).");
  }

  const street = clean(address.fullAddress || address.address, 250);
  const landmark = clean(address.landmark, 100);
  const line = landmark && !street.toLowerCase().includes(landmark.toLowerCase())
    ? clean([street, landmark].filter(Boolean).join(", "), 250)
    : street;
  if (!line) throw new DelhiveryInvalidRequestError("Customer delivery address is missing.");

  let pin = String(address.pincode || "").trim();
  if (!/^\d{6}$/.test(pin)) {
    // Only this delivery address may supply the pincode: another saved address could be
    // in a different city. Older apps put it in the city field.
    const match = `${line} ${address.city || ""}`.match(/\b\d{6}\b/);
    pin = match ? match[0] : "";
  }
  if (!/^\d{6}$/.test(pin)) {
    throw new DelhiveryInvalidRequestError("Customer delivery address is missing a valid 6-digit pincode.");
  }

  return {
    name: clean(address.name || customer.name || "Customer", 100),
    phone,
    address: line,
    city: clean(address.city, 50),
    state: clean(address.state, 50),
    pin,
  };
}

/**
 * Creates a forward (delivery) shipment with Delhivery.
 * Idempotent: an order that already has a live shipment returns that shipment.
 */
export async function createForwardOrder(orderId, options = {}) {
  const config = await getDelhiveryConfig();
  if (!config.forwardEnabled) {
    throw new DelhiveryInvalidRequestError("Delhivery delivery is currently disabled in settings.");
  }

  const order = await Order.findOne({ orderId })
    .populate("customer", "name phone email addresses")
    .populate("seller", "shopName name phone email address locality city state pincode delhiveryWarehouse")
    .populate("items.product", "name price sku");

  if (!order) throw new DelhiveryInvalidRequestError(`Order #${orderId} not found.`);

  const existingShipment = await Shipment.findOne({ internalOrderId: orderId, providerType: "forward" });

  if (existingShipment && [...LIVE_FORWARD_STATUSES, "DELIVERED"].includes(existingShipment.shipmentStatus)) {
    logger.info(`[Delhivery] Shipment already exists for order #${orderId} (AWB ${existingShipment.awbNumber})`);
    if (!order.awbNumber && existingShipment.awbNumber) {
      order.deliveryProvider = "delhivery";
      order.awbNumber = existingShipment.awbNumber;
      if (typeof order.save === "function") await order.save().catch(() => {});
    }
    return existingShipment;
  }

  // A cancelled waybill cannot be reused: Delhivery keeps the order id linked to it.
  // A cancelled Local booking is a different Delhivery system, so courier can take over.
  if (existingShipment && existingShipment.shipmentStatus === "CANCELLED" && !isLocalAwb(existingShipment.awbNumber)) {
    throw new DelhiveryInvalidRequestError(
      `Order #${orderId} already has a cancelled Delhivery shipment (AWB ${existingShipment.awbNumber || "n/a"}); it cannot be re-dispatched automatically.`
    );
  }

  const seller = order.seller || {};
  const pickup = resolveSellerPickupDetails(seller);
  const drop = resolveDropDetails(order);

  const grandTotal = Number(order.paymentBreakdown?.grandTotal ?? order.pricing?.total ?? 0);
  const isCod =
    String(order.paymentMode || "").toUpperCase() === "COD" ||
    String(order.payment?.method || "").toLowerCase() === "cash";

  let postal = null;
  if (config.autoServiceabilityCheck) {
    const serviceability = await checkForwardServiceability({
      pickupPincode: pickup.pin,
      deliveryPincode: drop.pin,
      isCod,
    });
    if (!serviceability.serviceable) {
      order.deliveryProvider = "delhivery";
      order.deliveryFailureReason = serviceability.reason;
      if (typeof order.save === "function") await order.save().catch(() => {});
      throw new DelhiveryServiceabilityError(serviceability.reason);
    }
    postal = serviceability.data?.deliveryInfo;
  } else {
    postal = await getPincodeServiceability(drop.pin).catch(() => null);
  }
  Object.assign(drop, cityStateFromPostal(postal));

  const pickupLocationName = await ensureSellerPickupLocation(seller);

  const productsDesc = clean(
    (order.items || [])
      .map((item) => item.name || item.product?.name)
      .filter(Boolean)
      .join(", ") || "Order items",
    200
  );
  const quantity = (order.items || []).reduce((sum, item) => sum + Number(item.quantity || 1), 0) || 1;

  const shipment = existingShipment ||
    new Shipment({
      orderMongoId: order._id,
      internalOrderId: order.orderId,
      clientOrderId: order.orderId,
      deliveryProvider: "delhivery",
      providerType: "forward",
      shipmentStatus: "PENDING",
      serviceabilityStatus: "serviceable",
      pickupDetails: {
        name: pickupLocationName,
        contact: pickup.phone,
        address: pickup.address,
        city: pickup.city,
        state: pickup.state,
        pincode: pickup.pin,
      },
      dropDetails: {
        name: drop.name,
        contact: drop.phone,
        address: drop.address,
        city: drop.city,
        state: drop.state,
        pincode: drop.pin,
      },
      environment: config.environment,
    });

  shipment.pickupLocationName = pickupLocationName;
  if (existingShipment && (isLocalAwb(existingShipment.awbNumber) || existingShipment.deliveryOtpEnabled || existingShipment.bookingUncertain)) {
    // Taking over from a Local booking: drop its rider, OTP and order id.
    shipment.shipmentStatus = "PENDING";
    shipment.awbNumber = undefined;
    shipment.rider = undefined;
    shipment.trackingUrl = undefined;
    shipment.deliveryOtp = null;
    shipment.deliveryOtpEnabled = false;
    shipment.bookingUncertain = false;
    shipment.environment = config.environment;
    order.awbNumber = null;
    order.deliveryMode = "courier";
  }
  await shipment.save();

  // Delhivery's manifestation API takes a form body: format=json&data=<json>
  const manifest = {
    pickup_location: { name: pickupLocationName },
    shipments: [
      {
        order: String(order.orderId),
        order_date: new Date(order.createdAt || Date.now()).toISOString().slice(0, 19).replace("T", " "),
        name: drop.name,
        add: drop.address,
        city: drop.city,
        state: drop.state,
        country: "India",
        phone: drop.phone,
        pin: drop.pin,
        payment_mode: isCod ? "COD" : "Prepaid",
        cod_amount: isCod ? grandTotal : 0,
        total_amount: grandTotal,
        products_desc: productsDesc,
        quantity: String(quantity),
        weight: String(config.defaultWeightGrams),
        shipping_mode: config.shippingMode,
        seller_name: clean(seller.shopName || seller.name, 100),
        seller_add: pickup.address,
        return_add: pickup.address,
        return_city: pickup.city,
        return_state: pickup.state,
        return_country: "India",
        return_pin: pickup.pin,
        return_phone: pickup.phone,
        ...(options.extraShipmentFields || {}),
      },
    ],
  };

  // Kept apart from tracking data. Customer name, phone and address are already in dropDetails.
  const sent = manifest.shipments[0];
  shipment.manifestRequest = {
    pickup_location: pickupLocationName,
    order: sent.order,
    order_date: sent.order_date,
    payment_mode: sent.payment_mode,
    cod_amount: sent.cod_amount,
    total_amount: sent.total_amount,
    quantity: sent.quantity,
    weight: sent.weight,
    shipping_mode: sent.shipping_mode,
    pin: sent.pin,
  };
  shipment.shippingModeRequested = sent.shipping_mode;

  try {
    let stored = shipment;
    const response = await sendDelhiveryRequest({
      method: "POST",
      path: "/api/cmu/create.json",
      form: { format: "json", data: JSON.stringify(manifest) },
    });

    const body = response.data || {};
    const packages = Array.isArray(body.packages) ? body.packages : [];
    const pkg = packages.find((p) => String(p?.refnum) === String(order.orderId)) || packages[0] || {};
    const waybill = pkg.waybill ? String(pkg.waybill) : "";
    const packageFailed = pkg.status && String(pkg.status).toLowerCase() !== "success";

    if (!waybill || body.success === false || packageFailed) {
      throw new DelhiveryOrderCreationFailedError(
        extractDelhiveryErrorMessage(body, "Delhivery rejected the shipment."),
        body
      );
    }

    shipment.awbNumber = waybill;
    shipment.delhiveryUploadWbn = body.upload_wbn ? String(body.upload_wbn) : undefined;
    shipment.shipmentStatus = "ORDER_CREATED";
    shipment.providerStatus = "Manifested";
    shipment.failureReason = null;
    shipment.lastProviderResponse = body;
    shipment.manifestResponse = body;
    shipment.lastProviderSyncAt = new Date();
    // A new waybill has no pickup yet; earlier attempts stay in pickupAttempts.
    shipment.pickupStatus = undefined;
    shipment.pickupRequestId = undefined;
    shipment.pickupDate = undefined;
    shipment.pickupTime = undefined;
    shipment.pickupRequestedAt = undefined;
    const returnedMode = pkg.shipping_mode || pkg.mode || body.shipping_mode || null;
    shipment.shippingModeReturned = returnedMode ? String(returnedMode) : undefined;
    logger.info(
      `[Delhivery] Order #${orderId} shipping mode requested=${sent.shipping_mode} returned=${returnedMode || "not in response"}`
    );
    if (returnedMode && String(returnedMode)[0].toUpperCase() !== String(sent.shipping_mode)[0].toUpperCase()) {
      logger.warn(`[Delhivery] Shipping mode mismatch for order #${orderId} (AWB ${waybill})`);
    }
    shipment.timeline.push({
      status: "ORDER_CREATED",
      providerStatus: "Manifested",
      description: `Delhivery shipment created (AWB ${waybill})`,
      source: "api",
      timestamp: new Date(),
    });
    await shipment.save();

    order.deliveryProvider = "delhivery";
    order.awbNumber = waybill;
    order.deliveryFailureReason = null;
    if (order.workflowStatus === "SELLER_ACCEPTED" || order.workflowStatus === "DELIVERY_SEARCH") {
      order.workflowStatus = "DELIVERY_SEARCH";
    }
    if (typeof order.save === "function") await order.save().catch(() => {});

    emitOrderStatusUpdate(order.orderId, {
      workflowStatus: order.workflowStatus,
      deliveryProvider: "delhivery",
      awbNumber: waybill,
    });

    if (config.autoPickupRequest) {
      // A manifested shipment is not yet scheduled for pickup. The result, good or bad, is
      // recorded on the shipment; a pickup failure never fails the shipment itself.
      try {
        const pickup = await schedulePickup({
          warehouse: pickupLocationName,
          shipments: [shipment],
          triggerSource: "automatic",
        });
        stored = pickup.updated[0] || shipment;
      } catch (pickupError) {
        logger.error(`[Delhivery] Could not record pickup result for order #${orderId}: ${pickupError.message}`);
      }
    }

    return stored;
  } catch (err) {
    shipment.shipmentStatus = "FAILED";
    shipment.failureReason = err.message;
    shipment.lastProviderResponse = err.details || { error: err.message };
    shipment.manifestResponse = shipment.lastProviderResponse;
    await shipment.save();

    order.deliveryProvider = "delhivery";
    order.deliveryFailureReason = err.message;
    if (typeof order.save === "function") await order.save().catch(() => {});

    logger.error(`[Delhivery] Failed to create shipment for order #${orderId}`, { error: err.message });
    throw err instanceof DelhiveryOrderCreationFailedError
      ? err
      : new DelhiveryOrderCreationFailedError(err.message, err.details);
  }
}

/**
 * Sets the lifecycle timestamp that belongs to a newly reached shipment status.
 */
export function applyForwardStatusTimestamps(shipment, shipmentStatus, at = new Date()) {
  if (shipmentStatus === "PICKED_UP" && !shipment.pickedUpAt) shipment.pickedUpAt = at;
  if (shipmentStatus === "DELIVERED" && !shipment.deliveredAt) shipment.deliveredAt = at;
  if (shipmentStatus === "CANCELLED" && !shipment.cancelledAt) shipment.cancelledAt = at;
  if (shipmentStatus === "FAILED" && !shipment.failedAt) shipment.failedAt = at;
}

/**
 * Cancels a shipment at Delhivery (POST /api/p/edit with cancellation=true).
 * Returns null when there is nothing live to cancel.
 */
export async function cancelForwardOrder(orderId, cancelReason = "Cancelled by user") {
  const shipment = await Shipment.findOne({ internalOrderId: orderId, providerType: "forward" });

  if (shipment?.shipmentStatus === "DELIVERED") {
    throw new DelhiveryInvalidRequestError("Cannot cancel: the Delhivery shipment is already delivered.");
  }
  if (isLocalAwb(shipment?.awbNumber)) {
    throw new DelhiveryInvalidRequestError("This is a Delhivery Local order; cancel it through Delhivery Local.");
  }
  if (!shipment || !shipment.awbNumber || !LIVE_FORWARD_STATUSES.includes(shipment.shipmentStatus)) {
    logger.info(`[Delhivery] No live shipment to cancel for order #${orderId}`);
    return null;
  }

  let body;
  try {
    const response = await sendDelhiveryRequest({
      method: "POST",
      path: "/api/p/edit",
      json: { waybill: shipment.awbNumber, cancellation: "true" },
    });
    body = response.data || {};
  } catch (err) {
    logger.error(`[Delhivery] Cancellation failed for order #${orderId}`, { error: err.message });
    throw new DelhiveryCancellationFailedError(err.message, err.details);
  }

  if (body.status !== true && String(body.status).toLowerCase() !== "success") {
    const message = extractDelhiveryErrorMessage(body, "Delhivery refused the cancellation.");
    logger.error(`[Delhivery] Cancellation refused for order #${orderId}`, { error: message });
    throw new DelhiveryCancellationFailedError(message, body);
  }

  const now = new Date();
  shipment.shipmentStatus = "CANCELLED";
  shipment.providerStatus = "Cancelled";
  shipment.cancelledAt = now;
  shipment.failureReason = cancelReason;
  if (!shipment.manifestResponse && shipment.lastProviderResponse?.packages) {
    shipment.manifestResponse = shipment.lastProviderResponse;
  }
  shipment.lastProviderResponse = body;
  shipment.lastProviderSyncAt = now;
  shipment.timeline.push({
    status: "CANCELLED",
    providerStatus: "Cancelled",
    description: `Cancelled with Delhivery: ${body.remark || cancelReason}`,
    source: "api",
    timestamp: now,
  });
  await shipment.save();

  return shipment;
}

/**
 * Fetches the latest scan from Delhivery and applies it to the shipment and the order.
 * Used by the reconciliation job and the admin "sync" action.
 */
export async function trackForwardOrder(orderIdOrAwb) {
  const shipment = await Shipment.findOne({
    $or: [{ internalOrderId: orderIdOrAwb }, { awbNumber: orderIdOrAwb }],
    providerType: "forward",
  });

  if (!shipment || !shipment.awbNumber) {
    throw new DelhiveryInvalidRequestError(`No Delhivery shipment found for identifier: ${orderIdOrAwb}`);
  }
  if (isLocalAwb(shipment.awbNumber)) {
    throw new DelhiveryInvalidRequestError("This is a Delhivery Local order; sync it through Delhivery Local.");
  }

  const config = await getDelhiveryConfig();
  let body;
  try {
    const response = await sendDelhiveryRequest({
      method: "GET",
      path: "/api/v1/packages/json/",
      params: { waybill: shipment.awbNumber },
    });
    body = response.data || {};
  } catch (err) {
    throw new DelhiveryTrackingFailedError(err.message, err.details);
  }

  const data = Array.isArray(body.ShipmentData) ? body.ShipmentData : [];
  const parcel = data[0]?.Shipment;

  if (!parcel) {
    // Delhivery does not know this waybill (e.g. a placeholder saved by older code).
    // Mark it FAILED so it stops being polled and the order can be dispatched again.
    if (shipment.environment === config.environment && LIVE_FORWARD_STATUSES.includes(shipment.shipmentStatus)) {
      const reason = `Delhivery does not recognise AWB ${shipment.awbNumber}`;
      shipment.shipmentStatus = "FAILED";
      shipment.failedAt = new Date();
      shipment.failureReason = reason;
      shipment.lastProviderSyncAt = new Date();
      shipment.timeline.push({ status: "FAILED", description: reason, source: "reconciliation", timestamp: new Date() });
      await shipment.save();
      await Order.updateOne({ orderId: shipment.internalOrderId }, { $set: { deliveryFailureReason: reason } });
    }
    throw new DelhiveryTrackingFailedError(`Delhivery has no data for AWB ${shipment.awbNumber}`, body);
  }

  const scan = parcel.Status || {};
  const rawStatus = String(scan.Status || "").trim();
  const statusType = String(scan.StatusType || "").trim();
  const normalizedStatus = mapDelhiveryStatus(rawStatus, statusType);
  const description = `Tracking: ${rawStatus}${scan.Instructions ? ` (${clean(scan.Instructions, 120)})` : ""}`;
  let reachedStatus = null;

  if (normalizedStatus && isValidForwardStatusTransition(shipment.shipmentStatus, normalizedStatus)) {
    if (shipment.shipmentStatus !== normalizedStatus || shipment.providerStatus !== rawStatus) {
      applyForwardStatusTimestamps(shipment, normalizedStatus);
      shipment.timeline.push({
        status: normalizedStatus,
        providerStatus: rawStatus,
        description,
        source: "reconciliation",
        timestamp: new Date(),
      });
    }
    shipment.shipmentStatus = normalizedStatus;
    shipment.providerStatus = rawStatus;
    reachedStatus = normalizedStatus;
  } else if (!normalizedStatus && rawStatus && rawStatus !== shipment.providerStatus) {
    shipment.providerStatus = rawStatus;
    shipment.timeline.push({
      status: shipment.shipmentStatus,
      providerStatus: rawStatus,
      description,
      source: "reconciliation",
      timestamp: new Date(),
    });
  }

  applyPickupStatus(shipment, reachedStatus, rawStatus);
  shipment.lastTrackingResponse = body;
  shipment.lastProviderSyncAt = new Date();
  await shipment.save();

  if (reachedStatus) {
    await syncOrderWithShipmentStatus(shipment, reachedStatus, { rawStatus, remarks: scan.Instructions || null });
  }

  return {
    shipmentId: shipment._id,
    internalOrderId: shipment.internalOrderId,
    awbNumber: shipment.awbNumber,
    shipmentStatus: shipment.shipmentStatus,
    providerStatus: shipment.providerStatus,
    statusLocation: scan.StatusLocation || null,
    lastSyncAt: shipment.lastProviderSyncAt,
  };
}
