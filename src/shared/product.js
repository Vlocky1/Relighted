// Where Relighted is sold: Dodo Payments, like Reboxed. Products: the Relighted lifetime licence (5 €),
// the Reboxed + Relighted pack (9 €, one key for both apps) and the free beta key. The ids and links
// come from the website's relighted-config.json until they are built in.
export const PRODUCT = {
  name: 'Relighted',
  price: '5 €',
  packPrice: '9 €',
  buyUrl: 'https://checkout.dodopayments.com/buy/pdt_0Nu0fsl46mnJFcyzmIkSn?quantity=1',
  packUrl: 'https://checkout.dodopayments.com/buy/pdt_0Nu0hvfxq9Ms3jNnfZdtl?quantity=1',
  dodoProductId: 'pdt_0Nu0fsl46mnJFcyzmIkSn',
  dodoPackProductId: 'pdt_0Nu0hvfxq9Ms3jNnfZdtl',
  // Open beta: its last day (included); a free beta key is asked, like Reboxed.
  betaEndsAt: '2027-03-31',
  betaUrl: 'https://checkout.dodopayments.com/buy/pdt_0Nu0gPAsyj4JOdU2NiUx3?quantity=1',
  dodoBetaProductId: 'pdt_0Nu0gPAsyj4JOdU2NiUx3',
  betaKeyRequired: true,
  betaDiscount: null,
  donateUrl: 'https://ko-fi.com/reboxed',
};

/** End of the beta (ms): local midnight after its last day, or null. */
export const betaEnd = (p = PRODUCT) => {
  if (!p.betaEndsAt) return null;
  const d = new Date(`${p.betaEndsAt}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return d.getTime();
};
