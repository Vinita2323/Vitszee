import crypto from "crypto";
import Shipment from "../../models/shipment.js";
import Order from "../../models/order.js";
import logger from "../logger.js";
import { getDelhiveryLocalConfig, isWithinCityBounds } from "./delhiveryLocalConfig.js";
import { sendDelhiveryLocalRequest, extractLocalErrorMessage } from "./delhiveryLocalClient.js";
import {
  mapLocalStatus,
  normalizeCancellationReason,
  localStatusLabel,
  LOCAL_VEHICLE_MODES,
} from "./delhiveryLocalStatusMapper.js";
import {
  DelhiveryLocalInvalidRequestError,
  DelhiveryLocalOrderCreationFailedError,
  DelhiveryLocalCancellationFailedError,
  DelhiveryLocalTrackingFailedError,
  DelhiveryLocalConfigError,
} from "./delhiveryLocalErrors.js";
import { getPincodeServiceability } from "../delhivery/delhiveryForwardService.js";
import { cityStateFromPostal } from "../delhivery/delhiveryPincode.js";
import { isDelhiveryLocalCodOnly, isCodOrder } from "../codRoutingService.js";
import { syncOrderWithShipmentStatus } from "../delhivery/delhiveryOrderSync.js";
import { isValidForwardStatusTransition } from "../delhivery/delhiveryStatusMapper.js";
import { resolveSellerPickupDetails, ensureSellerPickupLocation } from "../delhivery/delhiveryWarehouseService.js";
import { emitOrderStatusUpdate, emitToCustomer, emitToSeller, emitToOrder } from "../orderSocketEmitter.js";
import { emitNotificationEvent } from "../../modules/notifications/notification.emitter.js";
import { NOTIFICATION_EVENTS } from "../../modules/notifications/notification.constants.js";

// Endpoints (contract V6, all under the CoreOS gateway base URL).
const PATHS = {
  create: "/local/api/proxy/v1/shipper/orders/create",
  confirm: "/local/api/proxy/v1/shipper/orders/confirm",
  cancel: "/local/api/proxy/v1/shipper/orders/cancel",
  quote: "/local/api/proxy/v1/shipper/pricing/quote",
  track: (orderId) => `/local/api/proxy/v1/shipper/orders/${encodeURIComponent(orderId)}`,
};

// Shipment states that mean a real, live Local order exists at Delhivery.
export const LIVE_LOCAL_STATUSES = [
  "ORDER_CREATED",
  "RIDER_ASSIGNED",
  "RIDER_ARRIVED",
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
];

function str(value, maxLength = 250) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function tenDigitPhone(...candidates) {
  for (const candidate of candidates) {
    const digits = String(candidate || "").replace(/[^0-9]/g, "").slice(-10);
    if (digits.length === 10) return digits;
  }
  return "";
}

function geo(lat, lng) {
  // Delhivery Local requires at most 6 decimal places on coordinates.
  const round = (v) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(6) : null;
  };
  const latitude = round(lat);
  const longitude = round(lng);
  return latitude && longitude ? { latitude, longitude } : null;
}

/**
 * Normalises a city/state to a format Delhivery accepts (letters + spaces only).
 * Stored values are sometimes a whole address dumped into one field
 * ("Ranip, Gujarat, 382470"), which Delhivery rejects as "Invalid city format".
 * Takes the first comma-segment and strips digits/punctuation.
 */
function cleanCity(value) {
  if (!value) return "";
  const first = String(value).split(",")[0];
  return first.replace(/[^A-Za-z\s]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
}

/**
 * Extracts { latitude, longitude } from any location shape we store:
 *  - GeoJSON Point:  { type:"Point", coordinates:[lng, lat] }  (seller.location)
 *  - plain object:   { lat, lng } or { latitude, longitude }   (order.address.location)
 * Delhivery Local is geo-based, so sending coordinates is what makes hyperlocal
 * serviceability resolve reliably (a bare pincode often cannot pinpoint the stop).
 */
function extractGeo(loc, config) {
  if (!loc || typeof loc !== "object") return null;
  const g = Array.isArray(loc.coordinates) && loc.coordinates.length >= 2
    ? geo(loc.coordinates[1], loc.coordinates[0]) // GeoJSON stores [longitude, latitude]
    : geo(loc.lat ?? loc.latitude, loc.lng ?? loc.longitude);
  if (!g) return null;
  // Drop coordinates that fall outside the quick-delivery city. Sellers/customers are
  // sometimes saved with a placeholder from another city; sending those makes Delhivery
  // reject the order as unserviceable. Omitting them lets Delhivery geocode the address.
  if (config && !isWithinCityBounds(g.latitude, g.longitude, config)) {
    logger.warn("[DelhiveryLocal] Ignoring out-of-city coordinates; geocoding from address instead", {
      latitude: g.latitude,
      longitude: g.longitude,
    });
    return null;
  }
  return g;
}

/**
 * Builds the customer (drop) block from an order.
 */
function resolveDropDetails(order, config) {
  const address = order.address || {};
  const customer = order.customer || {};

  const phoneNumber = tenDigitPhone(address.phone, customer.phone);
  if (!phoneNumber) {
    throw new DelhiveryLocalInvalidRequestError("Customer phone number is missing or invalid (need 10 digits).");
  }

  const address1 = str(address.fullAddress || address.address, 250);
  if (!address1) throw new DelhiveryLocalInvalidRequestError("Customer delivery address is missing.");

  let pinCode = String(address.pincode || "").trim();
  if (!/^\d{6}$/.test(pinCode)) {
    const match = `${address1} ${address.city || ""}`.match(/\b\d{6}\b/);
    pinCode = match ? match[0] : "";
  }

  const geoLocation = extractGeo(address.location, config);

  // Address OR geolocation must be present; pinCode is optional when geo is supplied.
  if (!/^\d{6}$/.test(pinCode) && !geoLocation) {
    throw new DelhiveryLocalInvalidRequestError(
      "Customer address needs either a valid 6-digit pincode or geo-coordinates."
    );
  }

  return {
    contactDetails: {
      consigneeName: str(address.name || customer.name || "Customer", 100),
      countryCode: "+91",
      phoneNumber,
    },
    address1,
    ...(address.landmark ? { address2: str(address.landmark, 200) } : {}),
    ...(cleanCity(address.city) ? { city: cleanCity(address.city) } : {}),
    ...(cleanCity(address.state) ? { state: cleanCity(address.state) } : {}),
    ...(/^\d{6}$/.test(pinCode) ? { pinCode } : {}),
    ...(geoLocation ? { geoLocation } : {}),
  };
}

/**
 * Builds the seller (pickup) block from a seller doc.
 */
function resolvePickupDetails(seller, config) {
  const pickup = resolveSellerPickupDetails(seller); // { phone, address, city, state, pin }
  const phoneNumber = tenDigitPhone(pickup.phone, seller.phone);
  if (!phoneNumber) {
    throw new DelhiveryLocalInvalidRequestError("Seller pickup phone number is missing or invalid (need 10 digits).");
  }
  const address1 = str(pickup.address, 250);
  if (!address1) throw new DelhiveryLocalInvalidRequestError("Seller pickup address is missing.");

  const geoLocation = extractGeo(seller.location, config);

  if (!/^\d{6}$/.test(String(pickup.pin || "")) && !geoLocation) {
    throw new DelhiveryLocalInvalidRequestError(
      "Seller pickup address needs either a valid 6-digit pincode or geo-coordinates."
    );
  }

  return {
    contactDetails: {
      shipperName: str(seller.shopName || seller.name || "Seller", 100),
      countryCode: "+91",
      phoneNumber,
    },
    address1,
    ...(cleanCity(pickup.city) ? { city: cleanCity(pickup.city) } : {}),
    ...(cleanCity(pickup.state) ? { state: cleanCity(pickup.state) } : {}),
    ...(/^\d{6}$/.test(String(pickup.pin || "")) ? { pinCode: String(pickup.pin) } : {}),
    ...(geoLocation ? { geoLocation } : {}),
  };
}

function resolveItemDetails(order) {
  const descriptions = (order.items || [])
    .map((item) => item.name || item.product?.name)
    .filter(Boolean)
    .map((name) => str(name, 120));
  const value = Number(order.paymentBreakdown?.grandTotal ?? order.pricing?.total ?? 0) || 0;
  return {
    description: descriptions.length ? descriptions : ["Order items"],
    value: value > 0 ? value : 1,
  };
}

function resolveVehicleMode(order, config) {
  const requested = String(order.deliveryVehicleMode || "").trim();
  if (LOCAL_VEHICLE_MODES.includes(requested)) return requested;
  return LOCAL_VEHICLE_MODES.includes(config.defaultVehicleMode) ? config.defaultVehicleMode : "2-wheeler";
}

function buildWebhookBlock(config) {
  if (!config.webhookUrl) return null;
  const block = { url: config.webhookUrl };
  if (config.webhookSignatureKey) block.signatureKey = config.webhookSignatureKey;
  if (config.webhookApiKey) block.xApiKey = config.webhookApiKey;
  // A webhook needs at least one auth field; without one Delhivery rejects the create.
  if (!block.signatureKey && !block.xApiKey) return null;
  return block;
}

/**
 * Requests an intracity price quote (read-only). Also doubles as a serviceability check
 * (Delhivery answers 424 when the pickup/drop is outside a Local-serviceable zone).
 */
export async function getLocalQuote({ pickupDetails, dropDetails, stopDetails = null, customerDetails = null }) {
  const body = { pickupDetails, dropDetails };
  if (stopDetails) body.stopDetails = stopDetails;
  if (customerDetails) body.customerDetails = customerDetails;

  const response = await sendDelhiveryLocalRequest({ method: "POST", path: PATHS.quote, json: body });
  return response.data?.data || response.data;
}

// A booking that is still waiting for Delhivery's answer (client timeout is 25s).
const BOOKING_IN_PROGRESS_MS = 60 * 1000;

/** Errors where Delhivery clearly refused, so no rider can have been booked. */
const DEFINITE_REFUSALS = new Set([
  "DELHIVERY_LOCAL_INVALID_REQUEST",
  "DELHIVERY_LOCAL_CLIENT_VALIDATION",
  "DELHIVERY_LOCAL_SERVICEABILITY",
  "DELHIVERY_LOCAL_AUTH",
  "DELHIVERY_LOCAL_CONFIG",
  "DELHIVERY_LOCAL_ORDER_CREATION_FAILED",
]);

/** Picks the fare and turnaround for the requested vehicle out of a quote response. */
function readQuote(quote, vehicleMode) {
  const vehicle = (quote?.vehicles || []).find((v) => v?.type === vehicleMode);
  if (!vehicle) return null;
  const seconds = (v) => (Number(v) > 0 ? Number(v) : null);
  return {
    fare: Number(vehicle.fare?.amount) || null,
    pickupTatSec: seconds(vehicle.tat?.pickupTat),
    deliveryTatSec: seconds(vehicle.tat?.deliveryTat),
  };
}

/**
 * Creates a Local (intracity / quick) delivery order with Delhivery.
 * Idempotent: an order with an existing live Local order returns that shipment.
 */
export async function createLocalOrder(orderId, { rebook = false } = {}) {
  const config = await getDelhiveryLocalConfig();
  if (!config.hasCredentials) {
    throw new DelhiveryLocalConfigError(
      "Delhivery Local credentials are not configured (client id/secret/code)."
    );
  }

  const order = await Order.findOne({ orderId })
    .populate("customer", "name phone email addresses")
    .populate("seller", "shopName name phone email address locality city state pincode location delhiveryWarehouse")
    .populate("items.product", "name price sku");

  if (!order) throw new DelhiveryLocalInvalidRequestError(`Order #${orderId} not found.`);

  const state = [order.status, order.workflowStatus].map((v) => String(v || "").toUpperCase());
  if (state.some((v) => ["CANCELLED", "DELIVERED", "CREATED", "SELLER_PENDING"].includes(v))) {
    throw new DelhiveryLocalInvalidRequestError(`Order #${orderId} is not waiting for delivery.`);
  }
  if (String(order.paymentMode || "").toUpperCase() === "PENDING") {
    throw new DelhiveryLocalInvalidRequestError(`Order #${orderId} has no payment method yet.`);
  }
  if (isDelhiveryLocalCodOnly() && !isCodOrder(order)) {
    throw new DelhiveryLocalInvalidRequestError("Delhivery Local is set to Cash on Delivery orders only.");
  }

  const existingShipment = await Shipment.findOne({ internalOrderId: orderId, providerType: "forward" });
  // A courier parcel that is ready to dispatch is as live as a booked rider.
  if (existingShipment && [...LIVE_LOCAL_STATUSES, "DISPATCH_READY", "DELIVERED"].includes(existingShipment.shipmentStatus)) {
    logger.info(`[DelhiveryLocal] Order #${orderId} already has a live shipment (${existingShipment.awbNumber})`);
    return existingShipment;
  }
  if (existingShipment?.shipmentStatus === "CANCELLED" && !rebook) {
    throw new DelhiveryLocalInvalidRequestError(
      `Order #${orderId} already has a cancelled Local order (${existingShipment.awbNumber || "n/a"}); it cannot be re-dispatched automatically.`
    );
  }
  if (existingShipment?.bookingUncertain && !rebook) {
    throw new DelhiveryLocalInvalidRequestError(
      `Delhivery did not confirm the last booking for #${orderId}. Check the Delhivery panel before booking again.`
    );
  }
  if (
    existingShipment?.shipmentStatus === "PENDING" &&
    Date.now() - new Date(existingShipment.updatedAt || 0).getTime() < BOOKING_IN_PROGRESS_MS
  ) {
    throw new DelhiveryLocalInvalidRequestError(`A rider booking for #${orderId} is already in progress.`);
  }

  const seller = order.seller || {};
  const dropDetails = resolveDropDetails(order, config);
  const pickupDetails = resolvePickupDetails(seller, config);

  // City/state follow the pincode; the app's text is kept only if the lookup fails.
  if (dropDetails.pinCode) {
    const postal = await getPincodeServiceability(dropDetails.pinCode).catch(() => null);
    Object.assign(dropDetails, cityStateFromPostal(postal));
  }

  // Make sure the seller has a registered pickup location name (kept in sync with Express).
  try {
    await ensureSellerPickupLocation(seller);
  } catch (err) {
    logger.warn(`[DelhiveryLocal] Could not ensure seller pickup location for #${orderId}: ${err.message}`);
  }

  const isCod = isCodOrder(order);
  const vehicleMode = resolveVehicleMode(order, config);
  let quoted = null;

  // Optional serviceability pre-check via the quote endpoint.
  if (config.autoServiceabilityCheck) {
    try {
      const quote = await getLocalQuote({
        pickupDetails: { address1: pickupDetails.address1, city: pickupDetails.city, state: pickupDetails.state, pinCode: pickupDetails.pinCode, geoLocation: pickupDetails.geoLocation },
        dropDetails: { address1: dropDetails.address1, city: dropDetails.city, state: dropDetails.state, pinCode: dropDetails.pinCode, geoLocation: dropDetails.geoLocation },
        customerDetails: {
          customerName: dropDetails.contactDetails.consigneeName,
          countryCode: "+91",
          phoneNumber: dropDetails.contactDetails.phoneNumber,
        },
      });
      quoted = readQuote(quote, vehicleMode);
    } catch (err) {
      if (err.code === "DELHIVERY_LOCAL_SERVICEABILITY") {
        order.deliveryProvider = "delhivery";
        order.deliveryFailureReason = err.message;
        if (typeof order.save === "function") await order.save().catch(() => {});
        throw err;
      }
      logger.warn(`[DelhiveryLocal] Quote pre-check skipped for #${orderId}: ${err.message}`);
    }
  }

  const shipment =
    existingShipment ||
    new Shipment({
      orderMongoId: order._id,
      internalOrderId: order.orderId,
      clientOrderId: order.orderId,
      deliveryProvider: "delhivery",
      providerType: "forward",
      shipmentStatus: "PENDING",
      environment: config.isProduction ? "production" : "sandbox",
      pickupDetails: {
        name: pickupDetails.contactDetails.shipperName,
        contact: pickupDetails.contactDetails.phoneNumber,
        address: pickupDetails.address1,
        city: pickupDetails.city,
        state: pickupDetails.state,
        pincode: pickupDetails.pinCode,
        latitude: pickupDetails.geoLocation ? Number(pickupDetails.geoLocation.latitude) : undefined,
        longitude: pickupDetails.geoLocation ? Number(pickupDetails.geoLocation.longitude) : undefined,
      },
      dropDetails: {
        name: dropDetails.contactDetails.consigneeName,
        contact: dropDetails.contactDetails.phoneNumber,
        address: dropDetails.address1,
        city: dropDetails.city,
        state: dropDetails.state,
        pincode: dropDetails.pinCode,
        latitude: dropDetails.geoLocation ? Number(dropDetails.geoLocation.latitude) : undefined,
        longitude: dropDetails.geoLocation ? Number(dropDetails.geoLocation.longitude) : undefined,
      },
    });
  if (existingShipment) {
    // Starting a fresh booking: nothing from the earlier attempt may carry over.
    shipment.shipmentStatus = "PENDING";
    shipment.awbNumber = undefined;
    shipment.rider = undefined;
    shipment.trackingUrl = undefined;
    shipment.failureReason = null;
    shipment.bookingUncertain = false;
    shipment.cancelledAt = undefined;
    shipment.failedAt = undefined;
    order.awbNumber = null;
  }
  // One OTP per booking, shown only to the customer.
  const dropOtp = config.dropOtpEnabled ? String(crypto.randomInt(0, 10000)).padStart(4, "0") : null;
  shipment.deliveryOtpEnabled = Boolean(dropOtp);
  shipment.deliveryOtp = dropOtp;
  if (dropOtp) dropDetails.otpValue = dropOtp;

  if (quoted) {
    const customerFee = Number(order.paymentBreakdown?.deliveryFeeCharged ?? order.pricing?.deliveryFee ?? 0) || 0;
    const tatSec = (quoted.pickupTatSec || 0) + (quoted.deliveryTatSec || 0);
    shipment.serviceabilityDetails = {
      quote: { ...quoted, customerFee },
      checkedAt: new Date(),
      ...(tatSec ? { estimatedDeliveryTime: new Date(Date.now() + tatSec * 1000) } : {}),
    };
    if (quoted.fare > customerFee) {
      logger.warn("[DelhiveryLocal] Delhivery fare is higher than the delivery fee charged", {
        orderId,
        fare: quoted.fare,
        customerFee,
      });
    }
  }
  await shipment.save();

  const payload = {
    clientReferenceOrderId: String(order.orderId),
    serviceType: "local",
    vehicleMode,
    paymentType: isCod ? "COD" : "PrePaid",
    pickupDetails,
    dropDetails,
    itemDetails: resolveItemDetails(order),
    metadata: { readyToShip: config.readyToShip },
    ...(dropOtp
      ? { dropOtpConfig: { otpEnable: true, otpType: "CLIENT_GENERATED", otpValue: dropOtp } }
      : {}),
    ...(order.deliveryInstructions ? { deliveryInstructions: str(order.deliveryInstructions, 200) } : {}),
  };

  const webhook = buildWebhookBlock(config);
  if (webhook) payload.webhook = webhook;

  try {
    const response = await sendDelhiveryLocalRequest({ method: "POST", path: PATHS.create, json: payload });
    const body = response.data || {};
    const data = body.data || {};
    const crn = data.order_id || data.orderId;

    if (body.success !== true || data.success === false || !crn) {
      throw new DelhiveryLocalOrderCreationFailedError(
        extractLocalErrorMessage(body, "Delhivery Local rejected the order."),
        body
      );
    }

    const now = new Date();
    shipment.awbNumber = String(crn); // Local CRN order id lives in awbNumber (shared plumbing).
    shipment.shipmentStatus = "ORDER_CREATED";
    shipment.providerStatus = config.readyToShip ? "created" : "creating";
    shipment.failureReason = null;
    shipment.lastProviderResponse = body;
    shipment.lastProviderSyncAt = now;
    shipment.timeline.push({
      status: "ORDER_CREATED",
      providerStatus: shipment.providerStatus,
      description: `Delhivery Local order created (${crn})`,
      source: "api",
      timestamp: now,
    });
    await shipment.save();

    order.deliveryProvider = "delhivery";
    order.deliveryMode = "quick";
    order.awbNumber = String(crn);
    order.deliveryFailureReason = null;
    if (order.workflowStatus === "SELLER_ACCEPTED" || order.workflowStatus === "DELIVERY_SEARCH") {
      order.workflowStatus = "DELIVERY_SEARCH";
    }
    if (typeof order.save === "function") await order.save().catch(() => {});

    emitOrderStatusUpdate(order.orderId, {
      workflowStatus: order.workflowStatus,
      deliveryProvider: "delhivery",
      awbNumber: String(crn),
    });

    logger.info(`[DelhiveryLocal] Order #${orderId} created as ${crn}`);
    return shipment;
  } catch (err) {
    shipment.shipmentStatus = "FAILED";
    shipment.failedAt = new Date();
    shipment.failureReason = err.message;
    shipment.lastProviderResponse = err.details || { error: err.message };
    // Timeouts, network drops and 5xx may still have created the order at Delhivery.
    shipment.bookingUncertain = !DEFINITE_REFUSALS.has(err.code);
    await shipment.save();

    order.deliveryProvider = "delhivery";
    order.deliveryFailureReason = err.message;
    if (typeof order.save === "function") await order.save().catch(() => {});

    logger.error(`[DelhiveryLocal] Failed to create order #${orderId}: ${err.message}`);
    throw err instanceof DelhiveryLocalOrderCreationFailedError
      ? err
      : new DelhiveryLocalOrderCreationFailedError(err.message, err.details);
  }
}

/**
 * Confirms an order created with readyToShip=false so Delhivery starts fulfilment.
 */
export async function confirmLocalOrder(orderId) {
  const shipment = await Shipment.findOne({ internalOrderId: orderId, providerType: "forward" });
  if (!shipment || !shipment.awbNumber) {
    throw new DelhiveryLocalInvalidRequestError(`No Delhivery Local order found for #${orderId}.`);
  }
  const response = await sendDelhiveryLocalRequest({
    method: "POST",
    path: PATHS.confirm,
    json: { orderId: shipment.awbNumber, readyToShip: true },
  });
  const body = response.data || {};
  if (body.success !== true) {
    throw new DelhiveryLocalInvalidRequestError(extractLocalErrorMessage(body, "Delhivery Local confirm failed."), body);
  }
  shipment.providerStatus = "created";
  shipment.timeline.push({
    status: shipment.shipmentStatus,
    description: "Delhivery Local order confirmed (readyToShip)",
    source: "api",
    timestamp: new Date(),
  });
  await shipment.save();
  return shipment;
}

/**
 * Cancels a live Local order. Returns null when there is nothing live to cancel.
 */
export async function cancelLocalOrder(orderId, reason = "service is no longer required") {
  const shipment = await Shipment.findOne({ internalOrderId: orderId, providerType: "forward" });

  if (shipment?.shipmentStatus === "DELIVERED") {
    throw new DelhiveryLocalInvalidRequestError("Cannot cancel: the Delhivery Local order is already delivered.");
  }
  if (!shipment || !shipment.awbNumber || !LIVE_LOCAL_STATUSES.includes(shipment.shipmentStatus)) {
    logger.info(`[DelhiveryLocal] No live Local order to cancel for #${orderId}`);
    return null;
  }

  const cancellationReason = normalizeCancellationReason(reason);
  let body;
  try {
    const response = await sendDelhiveryLocalRequest({
      method: "POST",
      path: PATHS.cancel,
      json: { orderId: shipment.awbNumber, cancellationReason },
    });
    body = response.data || {};
  } catch (err) {
    logger.error(`[DelhiveryLocal] Cancellation failed for #${orderId}: ${err.message}`);
    throw new DelhiveryLocalCancellationFailedError(err.message, err.details);
  }

  if (body.success !== true) {
    const message = extractLocalErrorMessage(body, "Delhivery Local refused the cancellation.");
    throw new DelhiveryLocalCancellationFailedError(message, body);
  }

  const now = new Date();
  shipment.shipmentStatus = "CANCELLED";
  shipment.providerStatus = "cancelled";
  shipment.cancelledAt = now;
  shipment.failureReason = cancellationReason;
  shipment.lastProviderResponse = body;
  shipment.lastProviderSyncAt = now;
  shipment.timeline.push({
    status: "CANCELLED",
    providerStatus: "cancelled",
    description: `Cancelled with Delhivery Local: ${cancellationReason}`,
    source: "api",
    timestamp: now,
  });
  await shipment.save();
  return shipment;
}

/**
 * Applies a lifecycle timestamp for a newly reached Local status.
 */
function applyLocalTimestamps(shipment, status, at = new Date()) {
  if (status === "PICKED_UP" && !shipment.pickedUpAt) shipment.pickedUpAt = at;
  if (status === "DELIVERED" && !shipment.deliveredAt) shipment.deliveredAt = at;
  if (status === "CANCELLED" && !shipment.cancelledAt) shipment.cancelledAt = at;
  if (status === "FAILED" && !shipment.failedAt) shipment.failedAt = at;
}

/**
 * Applies a parsed Local fulfilment update (from track or webhook) to the shipment,
 * then reconciles the linked order. Shared by the tracking and webhook paths.
 */
export async function applyLocalFulfilment(shipment, { fulfilmentStatus, orderStatus, partnerInfo, trackingUrl, raw }) {
  const normalized = mapLocalStatus(fulfilmentStatus, orderStatus);
  const providerText = fulfilmentStatus || orderStatus || "";
  const now = new Date();
  const prevStatus = shipment.shipmentStatus;
  let reached = null;

  if (partnerInfo && (partnerInfo.name || partnerInfo.mobile || partnerInfo.vehicleNumber)) {
    shipment.rider = {
      id: partnerInfo.vehicleNumber || shipment.rider?.id,
      name: partnerInfo.name || shipment.rider?.name,
      phone: partnerInfo.mobile?.mobileNumber || shipment.rider?.phone,
      vehicleNumber: partnerInfo.vehicleNumber || shipment.rider?.vehicleNumber,
      vehicleType: partnerInfo.vehicleType || shipment.rider?.vehicleType,
      latitude: partnerInfo.location?.lat ?? shipment.rider?.latitude,
      longitude: partnerInfo.location?.long ?? shipment.rider?.longitude,
      lastLocationAt: now,
    };
  }

  if (normalized && isValidForwardStatusTransition(shipment.shipmentStatus, normalized)) {
    if (shipment.shipmentStatus !== normalized || shipment.providerStatus !== providerText) {
      applyLocalTimestamps(shipment, normalized, now);
      shipment.timeline.push({
        status: normalized,
        providerStatus: providerText,
        description: `Local: ${providerText}`,
        source: "reconciliation",
        timestamp: now,
      });
    }
    shipment.shipmentStatus = normalized;
    shipment.providerStatus = providerText;
    reached = normalized;
  } else if (!normalized && providerText && providerText !== shipment.providerStatus) {
    shipment.providerStatus = providerText;
    shipment.timeline.push({
      status: shipment.shipmentStatus,
      providerStatus: providerText,
      description: `Local: ${providerText}`,
      source: "reconciliation",
      timestamp: now,
    });
  }

  if (trackingUrl) shipment.trackingUrl = trackingUrl;
  shipment.lastProviderResponse = raw || shipment.lastProviderResponse;
  shipment.lastProviderSyncAt = now;
  await shipment.save();

  const transitioned = Boolean(reached) && reached !== prevStatus;
  if (reached === "CANCELLED") {
    // Delhivery dropping the rider (none found, etc.) must not cancel the customer's order.
    // Our own cancellations are already CANCELLED here, so they are not "transitioned".
    if (transitioned) await holdOrderForAdmin(shipment, providerText);
  } else if (reached) {
    await syncOrderWithShipmentStatus(shipment, reached, { rawStatus: providerText });
  }
  if (reached === "DELIVERED") await recordCodDue(shipment);

  // A held order is not cancelled, so do not tell the customer or seller that it is.
  const held = reached === "CANCELLED" && transitioned;
  await emitQuickDeliveryUpdate(shipment, { reached: held ? null : reached, providerText, transitioned, held });
  return reached;
}

/** Keeps the order open and flags it, so an admin can rebook, send by courier or cancel. */
async function holdOrderForAdmin(shipment, providerText) {
  const reason = `Delhivery cancelled the rider booking (${providerText || "cancelled"}). Admin action needed.`;
  const order = await Order.findOneAndUpdate(
    {
      orderId: shipment.internalOrderId,
      status: { $nin: ["delivered", "cancelled"] },
    },
    { $set: { deliveryFailureReason: reason } },
    { new: true }
  );
  if (order) logger.warn(`[DelhiveryLocal] Order #${shipment.internalOrderId} held for admin: ${reason}`);
}

/** Records the cash Delhivery now owes us for a delivered COD order (once). */
async function recordCodDue(shipment) {
  if (shipment.codRemittance?.status) return;
  const order = await Order.findOne({ orderId: shipment.internalOrderId })
    .select("paymentMode payment paymentBreakdown pricing")
    .lean();
  if (!order || !isCodOrder(order)) return;
  const amount = Number(order.paymentBreakdown?.grandTotal ?? order.pricing?.total ?? 0) || 0;
  shipment.codRemittance = { amount, status: "PENDING", dueAt: new Date() };
  await shipment.save();
}

/** Admin confirms Delhivery has paid the cash for one order. */
export async function markLocalCodReceived(orderId, { reference = "", receivedBy = "" } = {}) {
  const shipment = await Shipment.findOneAndUpdate(
    { internalOrderId: orderId, providerType: "forward", "codRemittance.status": "PENDING" },
    {
      $set: {
        "codRemittance.status": "RECEIVED",
        "codRemittance.receivedAt": new Date(),
        "codRemittance.receivedBy": String(receivedBy),
        "codRemittance.reference": str(reference, 100),
      },
    },
    { new: true }
  );
  if (!shipment) throw new DelhiveryLocalInvalidRequestError(`No pending COD amount for #${orderId}.`);
  return shipment;
}

/** Held orders and COD money, for the admin page. */
export async function getLocalAdminOverview() {
  const fields = "internalOrderId awbNumber shipmentStatus failureReason bookingUncertain codRemittance deliveredAt updatedAt";
  const local = { providerType: "forward", deliveryProvider: "delhivery" };

  // Failed bookings have no CRN, so they are found through the order's Local lane.
  const stopped = await Shipment.find({ ...local, shipmentStatus: { $in: ["CANCELLED", "FAILED"] } })
    .sort({ updatedAt: -1 })
    .limit(200)
    .select(fields)
    .lean();
  const open = await Order.find({
    orderId: { $in: stopped.map((s) => s.internalOrderId) },
    status: { $nin: ["delivered", "cancelled"] },
    deliveryMode: "quick",
  })
    .select("orderId deliveryFailureReason")
    .lean();
  const openById = new Map(open.map((o) => [o.orderId, o]));
  const needsAction = stopped
    .filter((s) => openById.has(s.internalOrderId))
    .map((s) => ({ ...s, reason: openById.get(s.internalOrderId).deliveryFailureReason || s.failureReason }));

  const cod = (status) =>
    Shipment.find({ ...local, "codRemittance.status": status }).sort({ updatedAt: -1 }).limit(200).select(fields).lean();
  const [codPending, codReceived] = await Promise.all([cod("PENDING"), cod("RECEIVED")]);
  const total = (rows) => rows.reduce((sum, r) => sum + (Number(r.codRemittance?.amount) || 0), 0);

  return {
    needsAction,
    codPending,
    codReceived,
    totals: { pending: total(codPending), received: total(codReceived) },
  };
}

const LOCAL_SYNC_AFTER_MS = 2 * 60 * 1000;

/** Safety net for missed webhooks: refreshes live Local orders that have gone quiet. */
export async function reconcileStaleLocalShipments(batchLimit = 50) {
  const config = await getDelhiveryLocalConfig();
  if (!config.hasCredentials) return { reconciled: 0, skipped: true };

  const stale = new Date(Date.now() - LOCAL_SYNC_AFTER_MS);
  const shipments = await Shipment.find({
    deliveryProvider: "delhivery",
    providerType: "forward",
    shipmentStatus: { $in: LIVE_LOCAL_STATUSES },
    awbNumber: /^CRN/i,
    $or: [{ lastProviderSyncAt: { $lt: stale } }, { lastProviderSyncAt: null }],
  })
    .limit(batchLimit)
    .lean();

  let reconciled = 0;
  for (const s of shipments) {
    try {
      await trackLocalOrder(s.awbNumber);
      reconciled++;
    } catch (err) {
      await Shipment.updateOne({ _id: s._id }, { $set: { lastProviderSyncAt: new Date() } }).catch(() => {});
      logger.warn(`[DelhiveryLocal Reconciliation] Failed to sync #${s.internalOrderId}: ${err.message}`);
    }
  }
  return { reconciled, total: shipments.length };
}

/** Rider details safe to show the seller and customer. */
function sanitizeRider(r) {
  if (!r || (!r.name && !r.phone && !r.vehicleNumber && !r.id)) return null;
  return {
    name: r.name || null,
    phone: r.phone || null,
    vehicleNumber: r.vehicleNumber || r.id || null,
    vehicleType: r.vehicleType || null,
    latitude: r.latitude ?? null,
    longitude: r.longitude ?? null,
  };
}

/**
 * Pushes a quick-delivery update (status label + rider + tracking link) to the
 * customer, seller and order rooms, and fires in-app + FCM notifications on the
 * key transitions. Delivered/cancelled notifications are handled by the shared
 * order sync, so here we only add rider-assigned / reached-shop / picked-up.
 */
async function emitQuickDeliveryUpdate(shipment, { reached, providerText, transitioned, held = false }) {
  let order = null;
  try {
    order = await Order.findOne({ orderId: shipment.internalOrderId })
      .select("orderId seller customer")
      .lean();
  } catch {
    order = null;
  }
  if (!order) return;

  const rider = held ? null : sanitizeRider(shipment.rider);
  const customerId = order.customer?.toString?.() || order.customer || null;
  const sellerId = order.seller?.toString?.() || order.seller || null;
  const payload = {
    orderId: order.orderId,
    provider: "delhivery-local",
    deliveryType: "quick",
    shipmentStatus: held ? "PENDING" : shipment.shipmentStatus,
    statusLabel: held ? "Arranging delivery" : localStatusLabel(providerText),
    rider,
    trackingUrl: shipment.trackingUrl || null,
    at: new Date().toISOString(),
  };

  try { emitToCustomer(customerId, { event: "order:quick:update", payload }); } catch { /* socket optional */ }
  try { emitToSeller(sellerId, { event: "order:quick:update", payload }); } catch { /* socket optional */ }
  try { emitToOrder(order.orderId, { event: "order:quick:update", payload }); } catch { /* socket optional */ }

  if (!transitioned) return;
  const base = {
    orderId: order.orderId,
    customerId,
    userId: customerId,
    sellerId,
    data: { rider, trackingUrl: shipment.trackingUrl || null },
  };
  if (reached === "RIDER_ASSIGNED") {
    emitNotificationEvent(NOTIFICATION_EVENTS.CUSTOMER_RIDER_ASSIGNED, base);
    emitNotificationEvent(NOTIFICATION_EVENTS.SELLER_RIDER_ASSIGNED, base);
  } else if (reached === "RIDER_ARRIVED") {
    emitNotificationEvent(NOTIFICATION_EVENTS.SELLER_DELIVERY_ARRIVED, base);
  } else if (reached === "OUT_FOR_DELIVERY") {
    emitNotificationEvent(NOTIFICATION_EVENTS.SELLER_DELIVERY_PICKED, base);
  }
}

/**
 * Fetches the latest Local order state and applies it to the shipment + order.
 * @param {string} orderIdOrCrn  internal order id or the Delhivery CRN.
 */
export async function trackLocalOrder(orderIdOrCrn) {
  const shipment = await Shipment.findOne({
    $or: [{ internalOrderId: orderIdOrCrn }, { awbNumber: orderIdOrCrn }],
    providerType: "forward",
  });
  if (!shipment || !shipment.awbNumber) {
    throw new DelhiveryLocalInvalidRequestError(`No Delhivery Local order found for identifier: ${orderIdOrCrn}`);
  }

  let body;
  try {
    const response = await sendDelhiveryLocalRequest({ method: "GET", path: PATHS.track(shipment.awbNumber) });
    body = response.data || {};
  } catch (err) {
    throw new DelhiveryLocalTrackingFailedError(err.message, err.details);
  }

  const data = body.data || body;
  await applyLocalFulfilment(shipment, {
    fulfilmentStatus: data.fulfilmentStatus,
    orderStatus: data.status,
    partnerInfo: data.partnerInfo,
    trackingUrl: data.trackingUrl,
    raw: body,
  });

  return {
    shipmentId: shipment._id,
    internalOrderId: shipment.internalOrderId,
    orderId: shipment.awbNumber,
    shipmentStatus: shipment.shipmentStatus,
    providerStatus: shipment.providerStatus,
    trackingUrl: data.trackingUrl || null,
    rider: shipment.rider || null,
    lastSyncAt: shipment.lastProviderSyncAt,
  };
}
