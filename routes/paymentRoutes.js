// routes/paymentRoutes.js
const express = require('express');
const crypto = require('crypto');
const moment = require('moment');

const Store = require('../models/Store');
const Transaction = require('../models/Transaction');
const { authRequired } = require('../utils/auth');

const router = express.Router();

/* ======================= Helpers ======================= */

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const twoDpStr = n => round2(n).toFixed(2);

// pull id from either {_id,id,sub} or string token
function getUserIdFromReq(req) {
  const u = req.user;
  if (!u) return null;
  if (typeof u === 'string') return u;
  if (typeof u === 'object') return u._id || u.id || u.sub || u.userId || null;
  return null;
}

// if someone pasted a full <form><script ... data-payment_button_id="...">
function extractButtonId(html) {
  const m = String(html || '').match(/data-payment_button_id="([^"]+)"/i);
  return m && m[1] ? m[1] : null;
}

// only allow safe chars for uid to avoid XSS/HTML issues
function sanitizeUid(s) {
  return String(s || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 64);
}

/**
 * Render a small, mobile-friendly page that embeds the Razorpay Payment Button.
 * We ALWAYS render our wrapper with CSS so the button is centered & large.
 * We also add hidden inputs so Razorpay sends notes[userId] & notes[storeId].
 */
function buildRazorpayButtonHTML(store, uid) {
  const buttonId = store.razorpayButtonId || extractButtonId(store.razorpayButtonHtml);
  const title = store.name || 'Store';
  const safeUid = sanitizeUid(uid);
  const storeIdStr = String(store._id || '');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta
    name="viewport"
    content="width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1"
  />
  <title>Pay ${title}</title>
  <style>
    :root { --ink:#0f1221; --muted:#65697a; --card:#ffffff; --border:#e8e8ef; }

    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, Inter, Arial, sans-serif;
      background: #f7f8fb;
      color: var(--ink);
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
    }
    .container {
      min-height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .card {
      width: 100%;
      max-width: 460px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 18px;
      box-shadow: 0 2px 12px rgba(0,0,0,.06);
    }
    h1 { font-size: 20px; margin: 0 0 6px; }
    p  { margin: 0 0 12px; color: var(--muted); }
    form { margin-top: 10px; }

    /* Make the embedded Razorpay button big & full-width */
    .razorpay-payment-button {
      display: block !important;
      width: 100% !important;
      height: 52px !important;
      line-height: 52px !important;
      border-radius: 12px !important;
      font-size: 18px !important;
      font-weight: 700 !important;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <h1>Pay ${title}</h1>
      <p>Complete your payment securely via Razorpay.</p>
      <form>
        <!-- These hidden fields travel back in Razorpay payload as payment.notes -->
        <input type="hidden" name="notes[storeId]" value="${storeIdStr}">
        ${safeUid ? `<input type="hidden" name="notes[userId]" value="${safeUid}">` : ''}

        <script
          src="https://checkout.razorpay.com/v1/payment-button.js"
          data-payment_button_id="${buttonId}"
          async>
        </script>
      </form>
    </div>
  </div>
</body>
</html>`;
}

/* ================== Razorpay Button Pay Page ================== */
/**
 * GET /api/pay/button/:storeId?uid=<USER_ID>
 * Opened inside your app (WebView/CustomTabs). We use ?uid to tag the payment to the current user.
 */
router.get('/button/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;
    const store = await Store.findById(storeId).lean();
    if (!store) return res.status(404).send('Store not found');

    if (!store.paymentEnabled || store.paymentProvider !== 'razorpay_button') {
      return res.status(400).send('Payments not enabled for this store');
    }

    const hasId = store.razorpayButtonId || extractButtonId(store.razorpayButtonHtml);
    if (!hasId) {
      return res.status(400).send('Razorpay button is not configured for this store');
    }

    const uid = req.query.uid || '';
    const html = buildRazorpayButtonHTML(store, uid);
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  } catch (err) {
    console.error('Serve Razorpay button page error:', err);
    return res.status(500).send('Server error');
  }
});

/* ================== Razorpay Webhook (captured + failed) ================== */
/**
 * POST https://<your-domain>/api/pay/razorpay/webhook
 * Events: "payment.captured" and "payment.failed"
 * Secret: RAZORPAY_WEBHOOK_SECRET
 */
function verifyRazorpaySignature(rawBody, signature, secret) {
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

router.post('/razorpay/webhook', express.raw({ type: '*/*' }), async (req, res) => {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!signature || !secret) return res.status(400).send('Missing webhook signature/secret');

    const rawBody = req.body; // Buffer
    if (!verifyRazorpaySignature(rawBody, signature, secret)) {
      return res.status(400).send('Invalid signature');
    }

    const event = JSON.parse(rawBody.toString('utf8'));
    const evt = event.event;

    if (evt !== 'payment.captured' && evt !== 'payment.failed') {
      return res.status(200).send('ignored');
    }

    const payment = event?.payload?.payment?.entity;
    if (!payment) return res.status(200).send('no payment');

    const provider = 'razorpay';
    const providerPaymentId = payment.id;
    const status = evt === 'payment.captured' ? 'success' : 'failed';

    // Razorpay amounts are paise
    const amountInr = round2((payment.amount || 0) / 100);
    const currency = payment.currency || 'INR';
    const method = payment.method || '';

    // Map to a store & user via Notes
    const notedStoreId = payment?.notes?.storeId || payment?.notes?.store_id || null;
    const notedUserId = payment?.notes?.userId || payment?.notes?.user_id || null;

    let storeId = null;
    if (notedStoreId) {
      const s = await Store.findById(notedStoreId).select('_id').lean();
      if (s) storeId = s._id;
    }

    const userId = notedUserId ? String(notedUserId) : null;

    // Idempotent upsert by provider+providerPaymentId
    await Transaction.findOneAndUpdate(
      { provider, providerPaymentId },
      {
        $set: {
          storeId,                     // may be null if not mapped
          userId,                      // now linked to the payer when provided
          billAmount: amountInr,
          discountPercent: null,
          discountedAmount: amountInr,
          paymentStatus: status,
          provider,
          providerPaymentId,
          method,
          currency,
          metadata: { notes: payment.notes || null }
        },
        $setOnInsert: {
          createdAt: new Date(payment.created_at * 1000)
        }
      },
      { upsert: true, new: true }
    );

    return res.status(200).send('ok');
  } catch (err) {
    console.error('Webhook error:', err);
    return res.status(500).send('Server error');
  }
});

/* ================== Reporting & Lists ================== */

router.get('/daily-report/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;

    const startOfDay = moment().startOf('day').toDate();
    const endOfDay = moment().endOf('day').toDate();

    const transactions = await Transaction.find({
      storeId,
      paymentStatus: 'success',
      createdAt: { $gte: startOfDay, $lte: endOfDay }
    })
      .populate('storeId', 'name')
      .sort({ createdAt: -1 });

    const totalCollected = transactions.reduce((sum, txn) => sum + (txn.discountedAmount || 0), 0);

    res.status(200).json({
      storeId,
      storeName: transactions[0]?.storeId?.name || '',
      date: moment().format('YYYY-MM-DD'),
      totalTransactions: transactions.length,
      totalCollected: round2(totalCollected),
      transactions: transactions.map(txn => ({
        billAmount: txn.billAmount,
        discountPercent: txn.discountPercent,
        discountedAmount: txn.discountedAmount,
        time: moment(txn.createdAt).format('HH:mm')
      }))
    });

  } catch (err) {
    console.error('DAILY REPORT ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch daily summary' });
  }
});

router.get('/daily-report/:storeId/csv', async (req, res) => {
  try {
    const { storeId } = req.params;

    const startOfDay = moment().startOf('day').toDate();
    const endOfDay = moment().endOf('day').toDate();

    const transactions = await Transaction.find({
      storeId,
      paymentStatus: 'success',
      createdAt: { $gte: startOfDay, $lte: endOfDay }
    }).sort({ createdAt: -1 });

    if (!transactions.length) {
      return res.status(404).json({ message: 'No transactions found for today' });
    }

    const rows = [
      ['Time', 'Bill Amount', 'Discount %', 'Discounted Amount'],
      ...transactions.map(txn => ([
        moment(txn.createdAt).format('HH:mm'),
        round2(txn.billAmount),
        txn.discountPercent ?? '',
        round2(txn.discountedAmount || 0)
      ]))
    ];
    const csv = rows.map(r => r.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');

    res.header('Content-Type', 'text/csv');
    res.attachment(`daily_report_${moment().format('YYYY-MM-DD')}.csv`);
    return res.send(csv);
  } catch (err) {
    console.error('CSV ERROR:', err);
    res.status(500).json({ error: 'Failed to export CSV' });
  }
});

/* ================== Lists ================== */

router.get('/transactions', async (_req, res) => {
  try {
    const transactions = await Transaction.find()
      .populate('storeId', 'name')
      .sort({ createdAt: -1 });

    const formatted = transactions.map(txn => ({
      transactionId: txn._id,
      userId: txn.userId,
      storeName: txn.storeId?.name || '',
      billAmount: txn.billAmount,
      discountPercent: txn.discountPercent,
      discountedAmount: txn.discountedAmount,
      paymentStatus: txn.paymentStatus,
      provider: txn.provider,
      providerPaymentId: txn.providerPaymentId,
      method: txn.method,
      currency: txn.currency,
      metadata: txn.metadata,
      createdAt: txn.createdAt
    }));

    res.status(200).json(formatted);
  } catch (err) {
    console.error('TXN LIST ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

/* ================== User-scoped lists (auth) ================== */

router.get('/transactions/mine', authRequired, async (req, res) => {
  try {
    const userId = getUserIdFromReq(req);
    if (!userId || typeof userId !== 'string') {
      return res.status(401).json({ error: 'Unauthorized: no user id' });
    }

    const txns = await Transaction.find({ userId: String(userId) })
      .sort({ createdAt: -1 })
      .populate('storeId', 'name');

    const formatted = txns.map(txn => ({
      transactionId: txn._id,
      userId: txn.userId,
      storeName: txn.storeId?.name || '',
      billAmount: txn.billAmount,
      discountPercent: txn.discountPercent,
      discountedAmount: txn.discountedAmount,
      paymentStatus: txn.paymentStatus,
      provider: txn.provider,
      providerPaymentId: txn.providerPaymentId,
      method: txn.method,
      currency: txn.currency,
      metadata: txn.metadata,
      createdAt: txn.createdAt
    }));

    res.status(200).json(formatted);
  } catch (err) {
    console.error('MINE TXN LIST ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch my transactions' });
  }
});

router.get('/transactions/store/:storeId/mine', authRequired, async (req, res) => {
  try {
    const userId = getUserIdFromReq(req);
    if (!userId || typeof userId !== 'string') {
      return res.status(401).json({ error: 'Unauthorized: no user id' });
    }

    const { storeId } = req.params;
    const txns = await Transaction.find({ storeId, userId: String(userId) })
      .sort({ createdAt: -1 })
      .populate('storeId', 'name');

    const formatted = txns.map(txn => ({
      transactionId: txn._id,
      userId: txn.userId,
      storeName: txn.storeId?.name || '',
      billAmount: txn.billAmount,
      discountPercent: txn.discountPercent,
      discountedAmount: txn.discountedAmount,
      paymentStatus: txn.paymentStatus,
      provider: txn.provider,
      providerPaymentId: txn.providerPaymentId,
      method: txn.method,
      currency: txn.currency,
      metadata: txn.metadata,
      createdAt: txn.createdAt
    }));

    res.status(200).json(formatted);
  } catch (err) {
    console.error('STORE MINE TXN ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch my store transactions' });
  }
});

module.exports = router;
