// api/create-order.js
// Creates a Razorpay order for a signed-in user. The price is computed on the
// server from the plan and slider values (never trusted from the client).
const Razorpay = require('razorpay');
const { rateLimit, verifyFirebaseUser, jsonBody } = require('./_lib/security');
const { quote } = require('./_lib/pricing');

module.exports = async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }
    if (!rateLimit(req, res, 'create-order', 10, 60 * 1000)) return;

    try {
        const user = await verifyFirebaseUser(req);
        if (!user) return res.status(401).json({ error: 'Please sign in again.' });

        const { planName, storage, api } = jsonBody(req);
        const q = quote(planName, storage, api);
        if (!q) return res.status(400).json({ error: 'Invalid plan selection.' });

        const keyId = process.env.RAZORPAY_KEY_ID;
        const keySecret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_SECRET;
        if (!keyId || !keySecret) {
            console.error('create-order: Razorpay env vars are not configured');
            return res.status(500).json({ error: 'Payments are not configured.' });
        }

        const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const order = await instance.orders.create({
            amount: q.rupees * 100, // paise
            currency: 'INR',
            receipt: `flow_${Date.now()}`,
            notes: { plan: q.plan, storage: String(q.storage), api: String(q.api), uid: user.uid }
        });

        return res.status(200).json({ id: order.id, amount: order.amount, currency: order.currency, keyId });
    } catch (err) {
        console.error('create-order failed:', err && err.message);
        return res.status(500).json({ error: 'Could not create order.' });
    }
};
