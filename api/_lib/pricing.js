// api/_lib/pricing.js
// Server-side source of truth for plan prices. Must match the sliders in
// pages/pricing.html. The client only sends the plan name and slider values;
// the amount charged is always computed here.
const PLANS = {
    Starter:      { margin: 500,  storageRate: 10, apiRate: 50, storage: [5, 50],   api: [1, 10] },
    Professional: { margin: 1500, storageRate: 8,  apiRate: 40, storage: [10, 100], api: [1, 20] },
    Enterprise:   { margin: 2500, storageRate: 5,  apiRate: 30, storage: [50, 500], api: [5, 100] }
};

/** Returns { plan, storage, api, rupees } or null if the input is invalid. */
function quote(planName, storage, api) {
    if (typeof planName !== 'string' || !Object.prototype.hasOwnProperty.call(PLANS, planName)) return null;
    const p = PLANS[planName];
    const s = Number(storage);
    const a = Number(api);
    if (!Number.isInteger(s) || !Number.isInteger(a)) return null;
    if (s < p.storage[0] || s > p.storage[1] || a < p.api[0] || a > p.api[1]) return null;
    return { plan: planName, storage: s, api: a, rupees: p.margin + s * p.storageRate + a * p.apiRate };
}

module.exports = { PLANS, quote };
