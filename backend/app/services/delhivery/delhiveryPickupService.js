import Shipment from "../../models/shipment.js";
import Order from "../../models/order.js";
import DelhiveryPickupSlot from "../../models/delhiveryPickupSlot.js";
import logger from "../logger.js";
import { getDelhiveryConfig } from "./delhiveryConfig.js";
import { sendDelhiveryRequest, extractDelhiveryErrorMessage } from "./delhiveryClient.js";
import { DelhiveryInvalidRequestError, DelhiveryPickupRequestError } from "./delhiveryErrors.js";

const IST_OFFSET_MS = 330 * 60 * 1000; // India has no daylight saving.
const LOCK_MS = 2 * 60 * 1000;
const AWAITING_PICKUP_STATUSES = ["ORDER_CREATED", "DISPATCH_READY"];
const COLLECTED_STATUSES = ["PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"];

// Wall clock in India, read through the getUTC* methods so the server timezone never matters.
const toIst = (date) => new Date(date.getTime() + IST_OFFSET_MS);

export const istDateString = (date = new Date()) => toIst(date).toISOString().slice(0, 10);

/** Today in India, or tomorrow from the cut-off hour (IST) onwards. */
export function resolvePickupDate(now, cutoffHour) {
  const ist = toIst(now);
  if (ist.getUTCHours() >= cutoffHour) ist.setUTCDate(ist.getUTCDate() + 1);
  return ist.toISOString().slice(0, 10);
}

function normalizeRequestedDate(date, now) {
  const text = String(date);
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) throw new DelhiveryInvalidRequestError("Pickup date is not a valid date.");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : istDateString(parsed);
  if (day < istDateString(now)) throw new DelhiveryInvalidRequestError("Pickup date is in the past.");
  return day;
}

async function buildPickupPayload(warehouse, { packageCount = 1, date = null, time = null } = {}) {
  const config = await getDelhiveryConfig();
  const now = new Date();
  return {
    environment: config.environment,
    payload: {
      pickup_location: warehouse,
      pickup_date: date ? normalizeRequestedDate(date, now) : resolvePickupDate(now, config.pickupCutoffHour),
      pickup_time: time || config.pickupTime,
      expected_package_count: packageCount,
    },
  };
}

async function sendPickup(payload) {
  // retries: 0 because Delhivery may have accepted a request whose reply never arrived.
  const response = await sendDelhiveryRequest({ method: "POST", path: "/fm/request/new/", json: payload, retries: 0 });
  const body = response.data || {};
  if (!body.pickup_id) {
    const error = new DelhiveryPickupRequestError(
      extractDelhiveryErrorMessage(body, "Delhivery refused the pickup request."),
      body
    );
    error.httpStatus = response.status;
    throw error;
  }
  return { body, httpStatus: response.status };
}

/**
 * Raw Delhivery pickup call. Records nothing; use schedulePickup for shipments.
 */
export async function createPickupRequest(warehouse, options = {}) {
  const { payload } = await buildPickupPayload(warehouse, options);
  return (await sendPickup(payload)).body;
}

/**
 * Claims the warehouse before calling Delhivery. Delhivery accepts a new pickup request for a
 * warehouse only after the previous one is completed, so an open request blocks a new one
 * until its pickup date has passed or one of its parcels has been collected.
 */
async function claimSlot(slotId, force) {
  const now = new Date();
  const open = await DelhiveryPickupSlot.findOne({ _id: slotId, state: "OPEN" }).lean();
  if (open) {
    const completed =
      open.shipmentIds?.length &&
      (await Shipment.exists({ _id: { $in: open.shipmentIds }, shipmentStatus: { $in: COLLECTED_STATUSES } }));
    if (completed) {
      await DelhiveryPickupSlot.updateOne(
        { _id: slotId, pickupRequestId: open.pickupRequestId },
        { $set: { state: "CLOSED" } }
      );
    }
  }

  const blockers = [{ state: "REQUESTING", lockedUntil: { $gt: now } }];
  if (!force) blockers.push({ state: "OPEN", pickupDate: { $gte: istDateString(now) } });

  try {
    const previous = await DelhiveryPickupSlot.findOneAndUpdate(
      { _id: slotId, $nor: blockers },
      { $set: { state: "REQUESTING", lockedUntil: new Date(now.getTime() + LOCK_MS) } },
      { upsert: true }
    );
    return { claimed: true, previous };
  } catch (err) {
    if (err.code !== 11000) throw err;
    return { claimed: false, slot: await DelhiveryPickupSlot.findById(slotId).lean() };
  }
}

// A timeout, network failure or 5xx leaves it unknown whether Delhivery booked the pickup.
function failureOutcome(err) {
  const noAnswer = err.code === "DELHIVERY_TIMEOUT" || err.code === "DELHIVERY_REQUEST_FAILED";
  return noAnswer && (!err.httpStatus || err.httpStatus >= 500) ? "UNKNOWN" : "REJECTED";
}

const trimResponse = (body) => (typeof body === "string" ? body.slice(0, 2000) : body ?? null);

async function requestPickup({ warehouse, shipments, packageCount, date, time, force }) {
  const { environment, payload } = await buildPickupPayload(warehouse, { packageCount, date, time });
  const result = { payload, requestedAt: new Date(), success: false };
  const slotId = `${environment}:${warehouse}`;

  const claim = await claimSlot(slotId, force);
  if (!claim.claimed) {
    const openId = claim.slot?.state === "OPEN" ? claim.slot.pickupRequestId : null;
    result.outcome = openId ? "SKIPPED_OPEN_REQUEST" : "SKIPPED_IN_PROGRESS";
    result.errorMessage = openId
      ? `Not sent: pickup request ${openId} for ${claim.slot.pickupDate} is still open for this warehouse. Check in the Delhivery panel that this parcel is included.`
      : "Not sent: another pickup request for this warehouse is in progress. Retry shortly.";
    result.statusCode = 409;
    return result;
  }

  // A forced request that fails must not forget the request that was already open.
  let release = { state: claim.previous?.state === "OPEN" ? "OPEN" : "CLOSED" };
  try {
    const { body, httpStatus } = await sendPickup(payload);
    Object.assign(result, { success: true, outcome: "SCHEDULED", body, httpStatus });
    release = {
      state: "OPEN",
      pickupRequestId: String(body.pickup_id),
      pickupDate: payload.pickup_date,
      requestedAt: result.requestedAt,
      shipmentIds: shipments.map((s) => s._id).filter(Boolean),
    };
  } catch (err) {
    Object.assign(result, {
      outcome: failureOutcome(err),
      errorMessage: String(err.message).slice(0, 500),
      httpStatus: err.httpStatus ?? null,
      body: err.details,
      statusCode: err.statusCode || 400,
    });
  } finally {
    // Never lose Delhivery's answer because the slot could not be updated; the lock expires.
    await DelhiveryPickupSlot.updateOne({ _id: slotId }, { $set: { ...release, lockedUntil: null } }).catch((err) =>
      logger.error(`[Delhivery] Could not release pickup slot ${slotId}: ${err.message}`)
    );
  }
  return result;
}

// Written with atomic updates, so requests running at the same time cannot drop each other's
// history. Returns the stored shipment.
async function recordAttempt(shipment, result, triggerSource) {
  const { payload } = result;
  const respondedAt = new Date();
  const pickupRequestId = result.success ? String(result.body.pickup_id) : undefined;

  const attempt = {
    pickupRequestId,
    shipmentId: shipment._id,
    awbNumber: shipment.awbNumber,
    warehouse: payload.pickup_location,
    pickupDate: payload.pickup_date,
    pickupTime: payload.pickup_time,
    packageCount: payload.expected_package_count,
    requestedAt: result.requestedAt,
    respondedAt,
    httpStatus: result.httpStatus ?? undefined,
    providerResponse: trimResponse(result.body),
    success: result.success,
    outcome: result.outcome,
    errorMessage: result.errorMessage,
    retryCount: shipment.pickupAttempts?.length || 0,
    triggerSource,
  };
  // Customers see the timeline, so provider error text stays in pickupAttempts.
  const timeline = {
    status: shipment.shipmentStatus,
    description: result.success
      ? `Pickup requested from Delhivery (id ${pickupRequestId}, ${payload.pickup_date} ${payload.pickup_time})`
      : "Delhivery pickup not yet confirmed",
    source: triggerSource === "manual" ? "manual" : "api",
    timestamp: respondedAt,
  };

  const update = { $push: { pickupAttempts: attempt, timeline } };
  if (result.success) {
    update.$set = {
      pickupRequestId,
      pickupStatus: "SCHEDULED",
      pickupDate: payload.pickup_date,
      pickupTime: payload.pickup_time,
      pickupRequestedAt: result.requestedAt,
    };
  }
  await Shipment.updateOne({ _id: shipment._id }, update);

  if (!result.success) {
    const pickupStatus =
      result.outcome === "UNKNOWN" ? "UNKNOWN" : result.outcome === "REJECTED" ? "FAILED" : "AWAITING_CONFIRMATION";
    // A later failed or skipped attempt must not hide a pickup that is still scheduled.
    await Shipment.updateOne(
      { _id: shipment._id, $or: [{ pickupStatus: { $ne: "SCHEDULED" } }, { pickupDate: { $lt: istDateString(respondedAt) } }] },
      { $set: { pickupStatus } }
    );
  }
  return Shipment.findById(shipment._id);
}

/**
 * Requests a pickup and records the attempt on every given shipment.
 */
export async function schedulePickup({
  warehouse,
  shipments = [],
  triggerSource,
  packageCount = 1,
  date = null,
  time = null,
  force = false,
}) {
  const result = await requestPickup({ warehouse, shipments, packageCount, date, time, force });
  if (!result.success) {
    logger.warn(`[Delhivery] Pickup ${result.outcome} for warehouse "${warehouse}": ${result.errorMessage}`);
  }

  result.shipmentsUpdated = 0;
  result.updated = [];
  for (const shipment of shipments) {
    try {
      result.updated.push(await recordAttempt(shipment, result, triggerSource));
      result.shipmentsUpdated += 1;
    } catch (err) {
      logger.error(`[Delhivery] Could not record pickup on AWB ${shipment.awbNumber}: ${err.message}`);
    }
  }
  return result;
}

const refuse = (statusCode, errorMessage) => ({
  success: false,
  outcome: "NOT_ELIGIBLE",
  statusCode,
  errorMessage,
  shipmentsUpdated: 0,
});

/**
 * Admin action: pickup for one order's shipment. No other shipment is read or written.
 */
export async function requestOrderPickup({ orderId, pickupLocation, date, time, force = false }) {
  // Request bodies are JSON: an object such as { $ne: null } must never reach a database query.
  if (typeof orderId !== "string" || !orderId.trim()) {
    throw new DelhiveryInvalidRequestError("orderId is required.");
  }
  if (time && !(typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(time))) {
    throw new DelhiveryInvalidRequestError("Pickup time must be HH:MM or HH:MM:SS.");
  }

  const shipment = await Shipment.findOne({
    internalOrderId: orderId,
    deliveryProvider: "delhivery",
    providerType: "forward",
  });
  if (!shipment) return refuse(404, "No Delhivery courier shipment found for this order.");

  const order = await Order.findOne({ orderId }).select("status workflowStatus").lean();
  if (
    shipment.shipmentStatus === "CANCELLED" ||
    String(order?.status).toLowerCase() === "cancelled" ||
    order?.workflowStatus === "CANCELLED"
  ) {
    return refuse(409, "This order or its shipment is cancelled.");
  }
  // CRN waybills belong to Delhivery Local.
  if (!shipment.awbNumber || /^CRN/i.test(shipment.awbNumber) || !shipment.pickupLocationName) {
    return refuse(409, "This shipment has no courier AWB or pickup location.");
  }
  if (!AWAITING_PICKUP_STATUSES.includes(shipment.shipmentStatus)) {
    return refuse(409, `This shipment is not awaiting pickup (status ${shipment.shipmentStatus}).`);
  }
  if (pickupLocation !== undefined && pickupLocation !== shipment.pickupLocationName) {
    return refuse(400, "pickupLocation does not match this order's shipment.");
  }

  // Older records may say "sandbox" or nothing, so only a clear staging/production clash is refused.
  const config = await getDelhiveryConfig();
  const known = ["staging", "production"];
  if (known.includes(shipment.environment) && shipment.environment !== config.environment) {
    return refuse(409, `This shipment was created in Delhivery ${shipment.environment}.`);
  }

  if (!force && shipment.pickupStatus === "SCHEDULED" && shipment.pickupDate >= istDateString()) {
    return refuse(
      409,
      `Pickup is already scheduled for this order (id ${shipment.pickupRequestId}, ${shipment.pickupDate}).`
    );
  }

  return schedulePickup({
    warehouse: shipment.pickupLocationName,
    shipments: [shipment],
    triggerSource: "manual",
    date,
    time,
    force,
  });
}

/**
 * Follows tracking scans for shipments that have pickup information.
 */
export function applyPickupStatus(shipment, shipmentStatus, rawStatus) {
  if (!shipment.pickupStatus) return;
  if (COLLECTED_STATUSES.includes(shipmentStatus)) shipment.pickupStatus = "PICKED_UP";
  else if (String(rawStatus).trim().toLowerCase() === "not picked") shipment.pickupStatus = "NOT_PICKED";
}
