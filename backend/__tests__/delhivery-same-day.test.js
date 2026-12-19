import { afterEach, describe, expect, it, jest } from "@jest/globals";

jest.unstable_mockModule("../app/models/order.js", () => ({ default: { findOne: jest.fn() } }));
jest.unstable_mockModule("../app/models/seller.js", () => ({ default: {} }));
jest.unstable_mockModule("../app/models/setting.js", () => ({
  default: { findOne: () => ({ lean: async () => ({}) }) },
}));

const { shouldRouteToInternalDelivery, isLocalCityCourierOnly } = await import("../app/services/codRoutingService.js");
const { resolveDeliveryLane } = await import("../app/services/finance/courierPricingService.js");
const { deliveryDisplay } = await import("../app/services/deliveryEstimate.js");

const seller = { city: "Ahmedabad", pincode: "382470" };
const address = { address: "New Ranip, Ahmedabad 382470", city: "Ahmedabad", pincode: "382470" };

describe("DELHIVERY_SAME_DAY", () => {
  afterEach(() => {
    delete process.env.DELHIVERY_SAME_DAY;
    delete process.env.DELHIVERY_LOCAL_ENABLED;
  });

  function enable() {
    process.env.DELHIVERY_SAME_DAY = "true";
    process.env.DELHIVERY_LOCAL_ENABLED = "true";
    process.env.DELHIVERY_LOCAL_CLIENT_ID = "id";
    process.env.DELHIVERY_LOCAL_CLIENT_SECRET = "secret";
    process.env.DELHIVERY_LOCAL_CLIENT_CODE = "code";
  }

  it("is off by default: in-city orders stay on courier", async () => {
    expect(isLocalCityCourierOnly()).toBe(true);
    expect((await resolveDeliveryLane({ seller, address, paymentMode: "COD" })).lane).toBe("courier");
  });

  it("sends in-city COD to Delhivery Local, never internal captains", async () => {
    enable();
    expect((await resolveDeliveryLane({ seller, address, paymentMode: "COD" })).lane).toBe("quick");
    expect(await shouldRouteToInternalDelivery("ORD-1", { paymentMode: "COD", seller, address })).toBe(false);
    expect(deliveryDisplay("quick").etaText).toBe("Same day");
  });

  it("keeps out-of-city orders on courier", async () => {
    enable();
    const away = { address: "Indore 452001", city: "Indore", pincode: "452001" };
    expect((await resolveDeliveryLane({ seller, address: away, paymentMode: "COD" })).lane).toBe("courier");
  });
});
