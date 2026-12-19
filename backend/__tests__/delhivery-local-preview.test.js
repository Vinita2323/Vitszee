import { jest, describe, it, expect, beforeEach, afterAll } from "@jest/globals";

const buildCheckoutPricingSnapshot = jest.fn(async () => ({
  sellerBreakdownEntries: [],
  aggregateBreakdown: {},
  sellerCount: 0,
  itemCount: 0,
}));
jest.unstable_mockModule("../app/services/checkoutPricingService.js", () => ({
  buildCheckoutPricingSnapshot,
}));

const { previewCheckoutFinance } = await import("../app/controller/orderFinanceController.js");

const previousCodOnly = process.env.DELHIVERY_LOCAL_COD_ONLY;

async function previewedPaymentMode(paymentMode) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await previewCheckoutFinance(
    {
      body: {
        items: [{ product: "507f1f77bcf86cd799439011", quantity: 1 }],
        address: { address: "Satellite", city: "Ahmedabad", pincode: "380015" },
        paymentMode,
      },
      user: { id: "507f1f77bcf86cd799439012" },
    },
    res,
  );
  expect(res.status).toHaveBeenCalledWith(200);
  return buildCheckoutPricingSnapshot.mock.calls.at(-1)[0].paymentMode;
}

describe("checkout preview payment mode", () => {
  beforeEach(() => buildCheckoutPricingSnapshot.mockClear());
  afterAll(() => {
    if (previousCodOnly === undefined) delete process.env.DELHIVERY_LOCAL_COD_ONLY;
    else process.env.DELHIVERY_LOCAL_COD_ONLY = previousCodOnly;
  });

  it("previews PENDING as COD when same-city delivery is COD-only", async () => {
    process.env.DELHIVERY_LOCAL_COD_ONLY = "true";
    expect(await previewedPaymentMode("PENDING")).toBe("COD");
    expect(await previewedPaymentMode("ONLINE")).toBe("ONLINE");
  });

  it("leaves the payment mode alone when the setting is off", async () => {
    process.env.DELHIVERY_LOCAL_COD_ONLY = "false";
    expect(await previewedPaymentMode("PENDING")).toBe("PENDING");
  });
});
