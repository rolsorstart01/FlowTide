// api/verify-payment.js
// Verifies a Razorpay payment on the server and only then upgrades the plan.
// Steps: signed-in user -> HMAC signature check -> order belongs to this user
// and is paid -> record payment once (idempotent) -> update users/{uid}.plan.
const crypto = require('crypto');
const Razorpay = require('razorpay');
const {
    rateLimit, verifyFirebaseUser, firestoreMerge, firestoreCreate, firestoreGet, safeEqualHex, jsonBody
} = require('./_lib/security');

const ID_RE = /^[A-Za-z0-9_]{6,64}$/;
const SIG_RE = /^[a-f0-9]{64}$/;

module.exports = async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    if (!rateLimit(req, res, 'verify-payment', 20, 60 * 1000)) return;

    try {
        const user = await verifyFirebaseUser(req);
        if (!user) return res.status(401).json({ error: 'Please sign in again.' });

        const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = jsonBody(req);
        if (!ID_RE.test(razorpay_order_id || '') || !ID_RE.test(razorpay_payment_id || '') ||
            !SIG_RE.test(razorpay_signature || '')) {
            return res.status(400).json({ error: 'Invalid payment details.' });
        }

        const keyId = process.env.RAZORPAY_KEY_ID;
        const keySecret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_SECRET;
        if (!keyId || !keySecret) return res.status(500).json({ error: 'Payments are not configured.' });

        const expected = crypto.createHmac('sha256', keySecret)
            .update(`${razorpay_order_id}|${razorpay_payment_id}`)
            .digest('hex');
        if (!safeEqualHex(expected, razorpay_signature)) {
            return res.status(400).json({ error: 'Payment verification failed.' });
        }

        const rzp = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const order = await rzp.orders.fetch(razorpay_order_id);
        const notes = (order && order.notes) || {};
        if (notes.uid !== user.uid) return res.status(403).json({ error: 'This order belongs to another account.' });
        if (order.status !== 'paid' && order.amount_paid < order.amount) {
            return res.status(400).json({ error: 'Payment not completed yet.' });
        }

        const firstTime = await firestoreCreate('payments', razorpay_payment_id, {
            uid: user.uid,
            orderId: razorpay_order_id,
            plan: notes.plan || '',
            amountPaise: Number(order.amount) || 0,
            createdAt: new Date()
        });
        // If the record already exists, re-apply the plan unless a previous
        // request finished doing so (e.g. the user update failed last time).
        let needsPlan = firstTime;
        if (!firstTime) {
            const existing = await firestoreGet(`payments/${razorpay_payment_id}`);
            const f = (existing && existing.fields) || {};
            if (f.uid && f.uid.stringValue !== user.uid) {
                return res.status(403).json({ error: 'This payment belongs to another account.' });
            }
            needsPlan = !(f.planApplied && f.planApplied.booleanValue === true);
        }
        if (needsPlan) {
            await firestoreMerge(`users/${user.uid}`, {
                plan: notes.plan || 'free',
                upgradedAt: new Date(),
                lastPaymentId: razorpay_payment_id
            });
            await firestoreMerge(`payments/${razorpay_payment_id}`, { planApplied: true });
        }
        return res.status(200).json({ ok: true, plan: notes.plan || 'free' });
    } catch (err) {
        console.error('verify-payment failed:', err && err.message);
        return res.status(500).json({ error: 'Could not verify payment.' });
    }
};
