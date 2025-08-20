// routes/paymentRoutes.js
const express = require('express');
const crypto = require('crypto');
const moment = require('moment');

const Store = require('../models/Store');
const Transaction = require('../models/Transaction');
const { authRequired } = require('../utils/auth'); // <-- NEW: use your existing auth

const router = express.Router();

/* ======================= Helpers ======================= */

const round2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// keep to 2dp string
const twoDpStr = n => round2(n).toFixed(2);

/**
 * Render a very small HTML page with the Razorpay Payment Button embedded.
 * Prefers `store.razorpayButtonHtml` (verbatim). Falls back to script with `razorpayButtonId`.
 */
function buildRazorpayButtonHTML(store) {
  if (store.razorpayButtonHtml) {
    // Trust this field as a full snippet pasted from Razorpay dashboard
    return String(store.razorpayButtonHtml);
  }

  // Fallback: script tag with the stored Button ID
  const buttonId = store.razorpayButtonId;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Pay ${store.name || 'Store'}</title>
  <style>
    :root{--ink:#0f1221;--muted:#65697a}
    *{box-sizing:border-box}
    body{font-family:system-ui,-apple-system,Segoe UI,Roboto,Inter,Arial,sans-serif;margin:0;background:#fff;color:var(--ink)}
    .wrap{max-width:560px;margin:0 auto;padding:24px}
    .card{border:1px solid #e8e8ef;border-radius:14px;padding:20px;box-shadow:0 1px 3px rgba(0,0,0,.04)}
    h1{font-size:18px;margin:0 0 6px}
    p{margin:0 0 14px;color:var(--muted)}
    form{margin-top:10px}
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>Pay ${store.name || 'Store'}</h1>
      <p>Complete your payment securely via Razorpay.</p>
      <form>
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
 * GET /api/pay/button/:storeId
 * Opens a minimal page that contains only the Razorpay Payment Button for that store.
 * Use a WebView in the Android app to open this URL.
 */
router.get('/button/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;
    const store = await Store.findById(storeId).lean();
    if (!store) return res.status(404).send('Store not found');

    if (!store.paymentEnabled || store.paymentProvider !== 'razorpay_button') {
      return res.status(400).send('Payments not enabled for this store');
    }

    if (!store.razorpayButtonHtml && !store.razorpayButtonId) {
      return res.status(400).send('Razorpay button is not configured for this store');
    }

    const html = buildRazorpayButtonHTML(store);
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(html);
  } catch (err) {
    console.error('Serve Razorpay button page error:', err);
    return res.status(500).send('Server error');
  }
});

/* ================== Razorpay Webhook (captured + failed) ================== */
/**
 * Set this URL in Razorpay Dashboard:
 *   POST https://<your-domain>/api/pay/razorpay/webhook
 * Events: select at least "payment.captured" and "payment.failed"
 * Secret: set a strong secret in .env as RAZORPAY_WEBHOOK_SECRET
 *
 * NOTE: We use express.raw only for this route to verify signatures correctly.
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

    // We care about payment.captured and payment.failed
    if (evt !== 'payment.captured' && evt !== 'payment.failed') {
      return res.status(200).send('ignored');
    }

    const payment = event?.payload?.payment?.entity;
    if (!payment) return res.status(200).send('no payment');

    const provider = 'razorpay';
    const providerPaymentId = payment.id;
    const status = evt === 'payment.captured' ? 'success' : 'failed';

    // Razorpay amounts are in paise
    const amountInr = round2((payment.amount || 0) / 100);
    const currency = payment.currency || 'INR';
    const method = payment.method || '';

    // Map to a store: recommended to put storeId in Button "Notes" in dashboard
    const notedStoreId = payment?.notes?.storeId || payment?.notes?.store_id || null;
    let storeId = null;

    if (notedStoreId) {
      const s = await Store.findById(notedStoreId).select('_id').lean();
      if (s) storeId = s._id;
    }

    // Idempotent upsert by provider+providerPaymentId (handles retries)
    await Transaction.findOneAndUpdate(
      { provider, providerPaymentId },
      {
        $set: {
          storeId,                     // may be null if not mapped
          userId: null,                // not available from webhook
          billAmount: amountInr,       // if you pass original bill via notes, set that instead
          discountPercent: null,       // unknown from webhook
          discountedAmount: amountInr, // equals paid amount
          paymentStatus: status,
          provider,
          providerPaymentId,
          method,
          currency,
          metadata: {
            notes: payment.notes || null
          }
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

/** GET /api/pay/daily-report/:storeId */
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

/** GET /api/pay/daily-report/:storeId/csv */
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

/** GET /api/pay/transactions */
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

/** GET /api/pay/transactions/store/:storeId */
router.get('/transactions/store/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;
    const transactions = await Transaction.find({ storeId }).sort({ createdAt: -1 });
    res.status(200).json(transactions);
  } catch (err) {
    console.error('STORE TXN ERROR:', err);
    res.status(500).json({ error: 'Failed to fetch store transactions' });
  }
});

/* ================== NEW: User-scoped lists ================== */

/** GET /api/pay/transactions/mine (requires auth) */
router.get('/transactions/mine', authRequired, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?._id || req.user; // depends on your auth
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const txns = await Transaction.find({ userId }).sort({ createdAt: -1 })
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

/** GET /api/pay/transactions/store/:storeId/mine (requires auth) */
router.get('/transactions/store/:storeId/mine', authRequired, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?._id || req.user;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const { storeId } = req.params;
    const txns = await Transaction.find({ storeId, userId }).sort({ createdAt: -1 })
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
