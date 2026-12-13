// Where Relighted is sold: Dodo Payments, like Reboxed. Products: the Relighted lifetime licence (5 €),
// the Reboxed + Relighted pack (9 €, one key for both apps) and the free beta key. The ids and links
// come from the website's relighted-config.json until they are built in.
export const PRODUCT = {
  name: 'Relighted',
  price: '5 €',
  packPrice: '9 €',
  buyUrl: null,
  packUrl: null,
  dodoProductId: null,
  dodoPackProductId: null,
  betaEndsAt: '2027-01-31',
  betaUrl: null,
  dodoBetaProductId: null,
  betaKeyRequired: false,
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
