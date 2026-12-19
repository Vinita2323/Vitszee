import crypto from "crypto";
import Setting from "../models/setting.js";
import Shipment from "../models/shipment.js";
import Order from "../models/order.js";
import Seller from "../models/seller.js";
import handleResponse from "../utils/helper.js";
import logger from "../services/logger.js";
import { getAdminDelhiveryConfig, getDelhiveryConfig } from "../services/delhivery/delhiveryConfig.js";
import {
  checkForwardServiceability,
  createForwardOrder,
  cancelForwardOrder,
  trackForwardOrder,
} from "../services/delhivery/delhiveryForwardService.js";
import { requestOrderPickup } from "../services/delhivery/delhiveryPickupService.js";
import { ensureSellerPickupLocation } from "../services/delhivery/delhiveryWarehouseService.js";
import { processDelhiveryWebhook } from "../services/delhivery/delhiveryWebhookService.js";
import { localStatusLabel, isLocalAwb } from "../services/delhiveryLocal/delhiveryLocalStatusMapper.js";

/**
 * GET /api/delhivery/config (Admin only)
 */
export const getDelhiverySettings = async (req, res) => {
  try {
    const config = await getAdminDelhiveryConfig();
    return handleResponse(res, 200, "Delhivery configuration retrieved", config);
  } catch (err) {
    return handleResponse(res, 500, err.message);
  }
};

/**
 * PUT /api/delhivery/config (Admin only)
 * Values set through environment variables continue to win over these.
 */
export const updateDelhiverySettings = async (req, res) => {
  try {
    const allowed = [
      "forwardEnabled",
      "environment",
      "baseUrl",
      "clientName",
      "fallbackPickupLocation",
      "autoServiceabilityCheck",
      "autoShipmentCreation",
      "autoRegisterSellerWarehouse",
      "autoPickupRequest",
      "defaultWeightGrams",
      "pickupTime",
      "pickupCutoffHour",
      "shippingMode",
      "reconciliationIntervalMinutes",
    ];
    const secrets = ["apiToken", "prodApiToken", "stagingApiToken", "webhookSecret"];

    let settingDoc = (await Setting.findOne()) || new Setting();
    if (!settingDoc.delhivery) settingDoc.delhivery = {};

    for (const key of allowed) {
      if (req.body?.[key] !== undefined) settingDoc.delhivery[key] = req.body[key];
    }
    for (const key of secrets) {
      const value = req.body?.[key];
      if (value && !String(value).includes("****")) settingDoc.delhivery[key] = value;
    }

    await settingDoc.save();
    return handleResponse(res, 200, "Delhivery configuration updated successfully", await getAdminDelhiveryConfig());
  } catch (err) {
    return handleResponse(res, 500, err.message);
  }
};

/**
 * POST /api/delhivery/test-connection (Admin only)
 */
export const testDelhiveryConnection = async (req, res) => {
  try {
    const { pickupPincode = "382480", deliveryPincode = "110009", isCod = false } = req.body || {};
    const result = await checkForwardServiceability({ pickupPincode, deliveryPincode, isCod: Boolean(isCod) });
    return handleResponse(res, 200, "Delhivery connection tested", result);
  } catch (err) {
    return handleResponse(res, 400, err.message, { details: err.details });
  }
};

/**
 * GET /api/delhivery/shipments (Admin only)
 */
export const getAdminShipments = async (req, res) => {
  try {
    const page = parseInt(req.query.page || "1", 10);
    const limit = parseInt(req.query.limit || "20", 10);
    const { status, search } = req.query;

    const filter = { deliveryProvider: "delhivery" };
    if (status) filter.shipmentStatus = status;
    if (search) {
      filter.$or = [
        { internalOrderId: { $regex: search, $options: "i" } },
        { awbNumber: { $regex: search, $options: "i" } },
      ];
    }

    const total = await Shipment.countDocuments(filter);
    const shipments = await Shipment.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    return handleResponse(res, 200, "Shipments retrieved", {
      items: shipments,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (err) {
    return handleResponse(res, 500, err.message);
  }
};

/**
 * GET /api/delhivery/shipments/:orderId (Admin only)
 */
export const getShipmentByOrderId = async (req, res) => {
  try {
    const shipment = await Shipment.findOne({ internalOrderId: req.params.orderId }).lean();
    if (!shipment) return handleResponse(res, 404, "Shipment not found");
    return handleResponse(res, 200, "Shipment details retrieved", shipment);
  } catch (err) {
    return handleResponse(res, 500, err.message);
  }
};

/**
 * Admins may act on any order; sellers only on their own, customers (tracking) on theirs.
 */
async function canAccessOrder(user, orderId) {
  if (user?.role === "admin") return true;
  const order = await Order.findOne({ orderId }).select("customer seller").lean();
  if (!order) return false;
  const userId = String(user?.id || "");
  if (user?.role === "seller") return String(order.seller) === userId;
  if (user?.role === "customer" || user?.role === "user") return String(order.customer) === userId;
  return false;
}

// Loaded only for Local orders, so the courier routes do not depend on the Local service.
const localService = () => import("../services/delhiveryLocal/delhiveryLocalService.js");

/**
 * POST /api/delhivery/shipments/:orderId/create-forward
 */
export const triggerForwardOrderCreation = async (req, res) => {
  try {
    const { orderId } = req.params;
    if (!(await canAccessOrder(req.user, orderId))) return handleResponse(res, 404, "Order not found");
    const shipment = await createForwardOrder(orderId);
    // The delivery OTP is for the customer only; never hand it to a seller.
    const safe = shipment?.toObject ? shipment.toObject() : { ...shipment };
    delete safe.deliveryOtp;
    return handleResponse(res, 200, "Delhivery shipment created", safe);
  } catch (err) {
    return handleResponse(res, err.statusCode || 400, err.message, { details: err.details });
  }
};

/**
 * POST /api/delhivery/shipments/:orderId/cancel (Admin only)
 */
export const triggerOrderCancellation = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { reason = "Cancelled by admin" } = req.body || {};
    const existing = await Shipment.findOne({ internalOrderId: orderId, providerType: "forward" }).select("awbNumber").lean();
    const shipment = isLocalAwb(existing?.awbNumber)
      ? await (await localService()).cancelLocalOrder(orderId, reason)
      : await cancelForwardOrder(orderId, reason);
    if (!shipment) return handleResponse(res, 200, "No live Delhivery shipment to cancel", null);
    return handleResponse(res, 200, "Shipment cancelled", shipment);
  } catch (err) {
    return handleResponse(res, err.statusCode || 400, err.message);
  }
};

/**
 * POST /api/delhivery/shipments/:orderId/sync (Admin only)
 */
export const syncShipmentTracking = async (req, res) => {
  try {
    const existing = await Shipment.findOne({
      $or: [{ internalOrderId: req.params.orderId }, { awbNumber: req.params.orderId }],
      providerType: "forward",
    }).select("awbNumber").lean();
    const result = isLocalAwb(existing?.awbNumber)
      ? await (await localService()).trackLocalOrder(req.params.orderId)
      : await trackForwardOrder(req.params.orderId);
    return handleResponse(res, 200, "Tracking synced with Delhivery", result);
  } catch (err) {
    return handleResponse(res, err.statusCode || 400, err.message);
  }
};

/**
 * POST /api/delhivery/pickup-request (Admin only)
 * Asks Delhivery to collect one order's parcel and records the result on that shipment.
 * `force` skips the local "already scheduled / open request" checks (e.g. the request was
 * cancelled in the Delhivery panel); Delhivery still applies its own rules.
 */
export const triggerPickupRequest = async (req, res) => {
  // A Delhivery 401/403 is not the admin's session expiring; the web app logs out on 401.
  const clientStatus = (status) => (status === 401 || status === 403 ? 502 : status || 400);
  try {
    const { orderId, pickupLocation, date, time, force } = req.body || {};
    const result = await requestOrderPickup({ orderId, pickupLocation, date, time, force: force === true });
    if (!result.success) {
      return handleResponse(res, clientStatus(result.statusCode), result.errorMessage, {
        outcome: result.outcome,
        shipmentsUpdated: result.shipmentsUpdated,
      });
    }
    return handleResponse(res, 200, "Pickup requested", {
      ...result.body,
      shipmentsUpdated: result.shipmentsUpdated,
    });
  } catch (err) {
    return handleResponse(res, clientStatus(err.statusCode), err.message);
  }
};

/**
 * POST /api/delhivery/sellers/:sellerId/register-pickup (Admin only)
 * Registers a seller's shop as a Delhivery pickup location.
 */
export const registerSellerPickupLocation = async (req, res) => {
  try {
    const seller = await Seller.findById(req.params.sellerId);
    if (!seller) return handleResponse(res, 404, "Seller not found");
    const name = await ensureSellerPickupLocation(seller);
    return handleResponse(res, 200, "Pickup location registered with Delhivery", { pickupLocation: name });
  } catch (err) {
    return handleResponse(res, err.statusCode || 400, err.message);
  }
};

/**
 * GET /api/delhivery/track/:identifier
 * Normalized tracking for customer / seller / admin.
 */
export const trackShipmentUnified = async (req, res) => {
  try {
    const { identifier } = req.params;
    const shipment = await Shipment.findOne({
      $or: [{ internalOrderId: identifier }, { awbNumber: identifier }],
    }).lean();

    if (!shipment || !(await canAccessOrder(req.user, shipment.internalOrderId))) {
      return handleResponse(res, 404, "Tracking details not found");
    }

    const isQuick = isLocalAwb(shipment.awbNumber);
    const role = req.user?.role;
    const isCustomer = role === "customer" || role === "user";
    const finished = ["DELIVERED", "CANCELLED", "FAILED"].includes(shipment.shipmentStatus);
    // Delhivery dropped the booking but the order is still open: an admin is rearranging it.
    let held = false;
    if (isQuick && role !== "admin" && ["CANCELLED", "FAILED"].includes(shipment.shipmentStatus)) {
      const order = await Order.findOne({ orderId: shipment.internalOrderId }).select("status").lean();
      held = Boolean(order) && !["delivered", "cancelled"].includes(order.status);
    }
    const rider = shipment.rider && (shipment.rider.name || shipment.rider.phone || shipment.rider.vehicleNumber || shipment.rider.id)
      ? {
          name: shipment.rider.name || null,
          phone: shipment.rider.phone || null,
          vehicleNumber: shipment.rider.vehicleNumber || shipment.rider.id || null,
          vehicleType: shipment.rider.vehicleType || null,
          latitude: shipment.rider.latitude ?? null,
          longitude: shipment.rider.longitude ?? null,
          lastLocationAt: shipment.rider.lastLocationAt || null,
        }
      : null;

    return handleResponse(res, 200, "Tracking information", {
      provider: isQuick ? "delhivery-local" : "delhivery",
      deliveryType: isQuick ? "quick" : "courier",
      internalOrderId: shipment.internalOrderId,
      awbNumber: shipment.awbNumber,
      shipmentStatus: held ? "PENDING" : shipment.shipmentStatus,
      status: held ? "PENDING" : shipment.shipmentStatus,
      providerStatus: shipment.providerStatus,
      statusLabel: held ? "Arranging delivery" : isQuick ? localStatusLabel(shipment.providerStatus) : undefined,
      rider: held ? null : rider,
      // Customer only, and only while a rider still has to hand the parcel over.
      deliveryOtp: isQuick && isCustomer && !finished ? shipment.deliveryOtp || null : null,
      estimatedDeliveryTime: isQuick && !finished ? shipment.serviceabilityDetails?.estimatedDeliveryTime || null : null,
      trackingUrl: shipment.trackingUrl || null,
      timeline: shipment.timeline?.map((t) => ({
        status: t.status,
        description: t.description,
        timestamp: t.timestamp,
      })),
      lastSyncAt: shipment.lastProviderSyncAt,
    });
  } catch (err) {
    return handleResponse(res, 500, err.message);
  }
};

/**
 * Verifies inbound Delhivery scan pushes using a shared secret.
 * Delhivery lets the client specify the headers it sends, so the secret is accepted as
 * `Authorization: Token <secret>`, `x-webhook-secret`, `token` or a `?token=` query param.
 * In production a callback without a configured secret is rejected.
 */
function isWebhookAuthorized(req, config) {
  if (!config.webhookSecret) {
    if (config.isProduction) {
      logger.error("[Delhivery Webhook] No webhook secret configured in production — rejecting callback.");
      return false;
    }
    logger.warn("[Delhivery Webhook] DELHIVERY_WEBHOOK_SECRET is not configured — webhook is unauthenticated.");
    return true;
  }

  const authHeader = req.headers["authorization"] || "";
  const provided =
    req.headers["x-webhook-secret"] ||
    req.headers["token"] ||
    req.headers["x-token"] ||
    authHeader.replace(/^Token\s+/i, "").replace(/^Bearer\s+/i, "") ||
    req.query?.token ||
    "";
  const expected = config.webhookSecret;

  if (!provided || provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

/**
 * POST /api/delhivery/webhook
 */
export const handleScanWebhook = async (req, res) => {
  try {
    const config = await getDelhiveryConfig();
    if (!isWebhookAuthorized(req, config)) {
      logger.warn("[Delhivery Webhook] Rejected: invalid or missing secret");
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    logger.info("[Delhivery Webhook] Scan received", { body: req.body });
    const result = await processDelhiveryWebhook(req.body, req.headers);
    return res.status(200).json({ success: true, result });
  } catch (err) {
    logger.error(`[Delhivery Webhook] Error: ${err.message}`);
    // Always answer 200 so Delhivery does not retry a scan we already logged.
    return res.status(200).json({ success: false, error: err.message });
  }
};
