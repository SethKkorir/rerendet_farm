// controllers/financeController.js — Financial Ledger & Invoicing Engine
import asyncHandler from 'express-async-handler';
import Invoice from '../models/Invoice.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import Order from '../models/Order.js';
import { logActivity } from '../utils/activityLogger.js';

// ==================== INVOICES CONTROLLER ====================

// @desc    Get all invoices with filtering, pagination and KPIs
// @route   GET /api/admin/invoices
export const getInvoices = asyncHandler(async (req, res) => {
  const { search, status, page = 1, limit = 20 } = req.query;
  const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);

  const query = {};
  if (status && status !== 'all') {
    query.status = status;
  }
  if (search) {
    query.$or = [
      { invoiceNumber: { $regex: search, $options: 'i' } },
      { 'client.name': { $regex: search, $options: 'i' } },
      { 'client.company': { $regex: search, $options: 'i' } },
      { 'client.email': { $regex: search, $options: 'i' } }
    ];
  }

  // Query manual invoices
  const [invoices, totalManualCount] = await Promise.all([
    Invoice.find(query).sort({ createdAt: -1 }).skip(skip).limit(parseInt(limit, 10)).lean(),
    Invoice.countDocuments(query)
  ]);

  // If manual invoices are fewer than 10, pull recent Orders as virtual invoices so the ledger is rich
  let combinedInvoices = [...invoices];
  let totalCount = totalManualCount;

  if (totalManualCount === 0 || (!status && !search)) {
    const recentOrders = await Order.find()
      .sort({ createdAt: -1 })
      .limit(25)
      .lean();

    const orderInvoices = recentOrders.map((ord) => ({
      _id: ord._id,
      invoiceNumber: `INV-${ord.orderNumber || ord._id.toString().slice(-6).toUpperCase()}`,
      orderId: ord._id,
      client: {
        name: `${ord.shippingAddress?.firstName || 'Valued'} ${ord.shippingAddress?.lastName || 'Customer'}`,
        email: ord.shippingAddress?.email || '',
        phone: ord.shippingAddress?.phone || '',
        company: '',
        address: ord.shippingAddress?.address || '',
        city: ord.shippingAddress?.town || ord.shippingAddress?.city || 'Nairobi',
        country: ord.shippingAddress?.country || 'Kenya'
      },
      items: (ord.items || []).map((it) => ({
        name: it.name,
        description: `Size: ${it.size}`,
        quantity: it.quantity,
        unitPrice: it.price,
        total: it.itemTotal || it.price * it.quantity
      })),
      subtotal: ord.subtotal || ord.total,
      taxRate: 16,
      taxAmount: ord.tax || 0,
      shippingCost: ord.deliveryFee || ord.shippingCost || 0,
      discount: 0,
      total: ord.total,
      currency: 'KES',
      issueDate: ord.createdAt,
      dueDate: ord.createdAt,
      paymentTerms: 'due_on_receipt',
      status: ord.paymentStatus === 'paid' ? 'paid' : ord.orderStatus === 'cancelled' ? 'cancelled' : 'pending',
      paymentMethod: ord.paymentMethod || 'MPESA',
      paymentReference: ord.transactionId || ord.manualTransactionId || '',
      isVirtualFromOrder: true,
      createdAt: ord.createdAt
    }));

    // Avoid duplicate invoice numbers if already in manual
    const existingNums = new Set(invoices.map((inv) => inv.invoiceNumber));
    const uniqueOrderInvoices = orderInvoices.filter((oi) => !existingNums.has(oi.invoiceNumber));

    combinedInvoices = [...invoices, ...uniqueOrderInvoices].sort(
      (a, b) => new Date(b.createdAt) - new Date(a.createdAt)
    );
    totalCount += uniqueOrderInvoices.length;
  }

  // Compute KPI metrics across invoices
  const totalInvoiced = combinedInvoices.reduce((acc, inv) => acc + (inv.total || 0), 0);
  const totalPaid = combinedInvoices
    .filter((inv) => inv.status === 'paid')
    .reduce((acc, inv) => acc + (inv.total || 0), 0);
  const totalPending = combinedInvoices
    .filter((inv) => inv.status === 'pending')
    .reduce((acc, inv) => acc + (inv.total || 0), 0);
  const overdueCount = combinedInvoices.filter((inv) => inv.status === 'overdue').length;

  res.json({
    success: true,
    data: {
      invoices: combinedInvoices,
      pagination: {
        total: totalCount,
        page: parseInt(page, 10),
        pages: Math.ceil(totalCount / parseInt(limit, 10))
      },
      metrics: {
        totalInvoiced,
        totalPaid,
        totalPending,
        overdueCount
      }
    }
  });
});

// @desc    Get single invoice by ID (or Order ID)
// @route   GET /api/admin/invoices/:id
export const getInvoiceById = asyncHandler(async (req, res) => {
  const { id } = req.params;

  let invoice = await Invoice.findById(id).lean();

  if (!invoice) {
    // Check if ID matches an Order
    const order = await Order.findById(id).lean();
    if (order) {
      let defaultSig = '';
      let defaultSigner = 'Authorized Farm Signatory';
      try {
        const Settings = (await import('../models/Settings.js')).default;
        const appSettings = await Settings.getSettings();
        if (appSettings?.store?.signature) defaultSig = appSettings.store.signature;
        if (appSettings?.store?.signatoryName) defaultSigner = appSettings.store.signatoryName;
      } catch (e) { }

      invoice = {
        _id: order._id,
        invoiceNumber: `INV-${order.orderNumber || order._id.toString().slice(-6).toUpperCase()}`,
        order: order._id,
        client: {
          name: `${order.shippingAddress?.firstName || 'Customer'} ${order.shippingAddress?.lastName || ''}`,
          email: order.shippingAddress?.email || '',
          phone: order.shippingAddress?.phone || '',
          company: '',
          kraPin: '',
          address: order.shippingAddress?.address || '',
          city: order.shippingAddress?.town || order.shippingAddress?.city || 'Nairobi',
          country: order.shippingAddress?.country || 'Kenya'
        },
        items: (order.items || []).map((it) => ({
          name: it.name,
          description: `Roast & Size: ${it.size}`,
          quantity: it.quantity,
          unitPrice: it.price,
          total: it.itemTotal || it.price * it.quantity
        })),
        subtotal: order.subtotal || order.total,
        taxRate: 16,
        taxAmount: order.tax || 0,
        shippingCost: order.deliveryFee || order.shippingCost || 0,
        discount: 0,
        total: order.total,
        currency: 'KES',
        issueDate: order.createdAt,
        dueDate: order.createdAt,
        paymentTerms: 'due_on_receipt',
        status: order.paymentStatus === 'paid' ? 'paid' : order.orderStatus === 'cancelled' ? 'cancelled' : 'pending',
        paymentMethod: order.paymentMethod || 'MPESA',
        paymentReference: order.transactionId || order.manualTransactionId || '',
        notes: order.notes || '',
        paymentInstructions: 'M-Pesa Paybill: 516600 | Account: 934558',
        signatureImage: defaultSig,
        signatoryName: defaultSigner,
        isVirtualFromOrder: true,
        createdAt: order.createdAt
      };
    }
  }

  if (!invoice) {
    res.status(404);
    throw new Error('Invoice not found');
  }

  res.json({ success: true, data: invoice });
});

// @desc    Create manual B2B / wholesale invoice
// @route   POST /api/admin/invoices
export const createInvoice = asyncHandler(async (req, res) => {
  const {
    invoiceNumber,
    issuer,
    client,
    items,
    taxRate = 0,
    shippingCost = 0,
    discount = 0,
    currency = 'KES',
    issueDate,
    dueDate,
    paymentTerms = 'due_on_receipt',
    paymentMethod = 'MPESA',
    notes,
    paymentInstructions,
    signatureImage,
    signatoryName
  } = req.body;

  if (!client?.name || !String(client.name).trim()) {
    res.status(400);
    throw new Error('Client name is required');
  }

  if (!items || items.length === 0) {
    res.status(400);
    throw new Error('At least one invoice line item is required');
  }

  const isCustomIssuer = issuer?.mode === 'custom';
  if (isCustomIssuer && !String(issuer?.name || '').trim()) {
    res.status(400);
    throw new Error('Business / Issuer name is required for custom invoices');
  }

  // Calculate financials accurately
  const subtotal = items.reduce((acc, it) => acc + (Number(it.quantity) || 1) * (Number(it.unitPrice) || 0), 0);
  const parsedTaxRate = Math.max(0, Number(taxRate) || 0);
  const taxAmount = parsedTaxRate > 0 ? Math.round((subtotal * parsedTaxRate) / 100) : 0;
  const total = Math.max(0, subtotal + taxAmount + Number(shippingCost || 0) - Number(discount || 0));

  // Auto-generate invoice number if not provided, and prevent duplicate error crashes
  let generatedNumber = String(invoiceNumber || '').trim() || `INV-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
  const existing = await Invoice.findOne({ invoiceNumber: generatedNumber }).lean();
  if (existing) {
    res.status(409);
    throw new Error(`Invoice number "${generatedNumber}" already exists. Please use a different number.`);
  }

  let finalSignature = typeof signatureImage === 'string' ? signatureImage : '';
  let finalSignatoryName = typeof signatoryName === 'string' && signatoryName.trim()
    ? signatoryName.trim()
    : (isCustomIssuer ? '' : 'Authorized Signatory');

  // Only auto-pull Rerendet settings signature when issuing as Rerendet (never leak into custom business invoices)
  if (!isCustomIssuer && !finalSignature && signatureImage === undefined) {
    try {
      const Settings = (await import('../models/Settings.js')).default;
      const appSettings = await Settings.getSettings();
      if (appSettings?.store?.signature) finalSignature = appSettings.store.signature;
      if (appSettings?.store?.signatoryName) finalSignatoryName = appSettings.store.signatoryName;
    } catch (e) { }
  }

  const normalizedIssuer = isCustomIssuer
    ? {
        mode: 'custom',
        name: String(issuer?.name || '').trim(),
        tagline: String(issuer?.tagline || '').trim(),
        email: String(issuer?.email || '').trim(),
        phone: String(issuer?.phone || '').trim(),
        address: String(issuer?.address || '').trim(),
        kraPin: String(issuer?.kraPin || '').trim(),
        logo: typeof issuer?.logo === 'string' ? issuer.logo : ''
      }
    : {
        mode: 'rerendet',
        name: String(issuer?.name || '').trim(),
        tagline: String(issuer?.tagline || '').trim(),
        email: String(issuer?.email || '').trim(),
        phone: String(issuer?.phone || '').trim(),
        address: String(issuer?.address || '').trim(),
        kraPin: String(issuer?.kraPin || '').trim(),
        logo: typeof issuer?.logo === 'string' ? issuer.logo : ''
      };

  const invoice = new Invoice({
    invoiceNumber: generatedNumber,
    issuer: normalizedIssuer,
    client,
    items: items.map((it) => ({
      name: String(it.name || '').trim(),
      description: String(it.description || '').trim(),
      quantity: Math.max(1, Number(it.quantity) || 1),
      unitPrice: Math.max(0, Number(it.unitPrice) || 0),
      total: (Math.max(1, Number(it.quantity) || 1)) * (Math.max(0, Number(it.unitPrice) || 0))
    })),
    subtotal,
    taxRate: parsedTaxRate,
    taxAmount,
    shippingCost: Math.max(0, Number(shippingCost) || 0),
    discount: Math.max(0, Number(discount) || 0),
    total,
    currency: String(currency || 'KES').trim().toUpperCase(),
    issueDate: issueDate || new Date(),
    dueDate: dueDate || new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    paymentTerms,
    status: 'pending',
    paymentMethod,
    signatureImage: finalSignature,
    signatoryName: finalSignatoryName,
    notes: typeof notes === 'string' ? notes.trim() : '',
    paymentInstructions: typeof paymentInstructions === 'string'
      ? paymentInstructions.trim()
      : (isCustomIssuer ? '' : 'M-Pesa Paybill: 516600 | Account: 934558'),
    createdBy: req.user._id
  });

  const created = await invoice.save();

  await logActivity(
    req,
    'INVOICE_CREATE',
    `Created invoice ${created.invoiceNumber} (${isCustomIssuer ? normalizedIssuer.name : 'Rerendet'}) for ${client.name} (${created.currency} ${total.toLocaleString()})`,
    created._id.toString(),
    { actionCategory: 'business_event' }
  );

  res.status(201).json({ success: true, data: created });
});

// @desc    Update invoice status (e.g., mark as paid or cancelled)
// @route   PATCH /api/admin/invoices/:id/status
export const updateInvoiceStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, paymentReference } = req.body;

  const invoice = await Invoice.findById(id);

  if (!invoice) {
    // If it's an Order ID, update Order payment status
    const order = await Order.findById(id);
    if (order) {
      order.paymentStatus = status === 'paid' ? 'paid' : order.paymentStatus;
      if (paymentReference) order.transactionId = paymentReference;
      await order.save();
      return res.json({ success: true, message: `Order payment marked as ${status}` });
    }

    res.status(404);
    throw new Error('Invoice not found');
  }

  invoice.status = status;
  if (status === 'paid') {
    invoice.paidAt = new Date();
  }
  if (paymentReference) {
    invoice.paymentReference = paymentReference;
  }

  await invoice.save();

  await logActivity(
    req,
    'INVOICE_STATUS_UPDATE',
    `Invoice ${invoice.invoiceNumber} status set to ${status}`,
    invoice._id.toString()
  );

  res.json({ success: true, data: invoice });
});

// @desc    Delete invoice
// @route   DELETE /api/admin/invoices/:id
export const deleteInvoice = asyncHandler(async (req, res) => {
  const invoice = await Invoice.findById(req.params.id);
  if (invoice) {
    await invoice.deleteOne();
    return res.json({ success: true, message: 'Invoice deleted successfully' });
  }

  // If not found in standalone invoices collection (e.g. order-derived), respond cleanly
  res.json({ success: true, message: 'Invoice record removed' });
});

// ==================== TRANSACTIONS CONTROLLER ====================

// @desc    Get financial transactions ledger
// @route   GET /api/admin/transactions
export const getTransactions = asyncHandler(async (req, res) => {
  const { search, provider, status, startDate, endDate, page = 1, limit = 50 } = req.query;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
  const skip = (pageNum - 1) * limitNum;

  // Auto-sync any verified payments / order confirmations that do not have a PaymentTransaction record
  try {
    const paidOrders = await Order.find({
      $or: [
        { paymentConfirmations: { $exists: true, $not: { $size: 0 } } },
        { 'paymentConfirmation.mpesaCode': { $exists: true, $ne: '' } },
        { manualTransactionId: { $exists: true, $ne: '' } }
      ]
    }).select('_id orderNumber total totalPaid paymentConfirmations paymentConfirmation manualTransactionId transactionId contact shippingAddress createdAt paymentMethod').lean();

    for (const ord of paidOrders) {
      const confirmations = ord.paymentConfirmations && ord.paymentConfirmations.length > 0
        ? ord.paymentConfirmations
        : [{
            mpesaCode: ord.paymentConfirmation?.mpesaCode || ord.manualTransactionId || ord.transactionId,
            amountReceived: ord.totalPaid || ord.total || 0,
            confirmedAt: ord.createdAt
          }];

      for (const conf of confirmations) {
        if (!conf || !conf.mpesaCode) continue;
        const cleanReceipt = String(conf.mpesaCode).trim().toUpperCase();
        if (!cleanReceipt) continue;

        const exists = await PaymentTransaction.findOne({
          $or: [
            { transactionId: cleanReceipt },
            { mpesaReceiptNumber: cleanReceipt }
          ]
        });

        if (!exists) {
          await PaymentTransaction.create({
            order: ord._id,
            orderId: ord._id,
            provider: (ord.paymentMethod || 'MPESA').toUpperCase() === 'CARD' ? 'STRIPE' : 'MPESA',
            transactionId: cleanReceipt,
            mpesaReceiptNumber: cleanReceipt,
            phoneNumber: ord.contact?.phone || ord.shippingAddress?.phone || null,
            phone: ord.contact?.phone || ord.shippingAddress?.phone || null,
            amount: Number(conf.amountReceived) || Number(ord.total) || 0,
            currency: 'KES',
            status: 'SUCCESS',
            reconciliationState: 'NONE',
            metadata: {
              source: 'order_sync',
              orderNumber: ord.orderNumber,
              receiptNumber: conf.receiptNumber || null
            },
            processedAt: conf.confirmedAt || ord.createdAt,
            createdAt: conf.confirmedAt || ord.createdAt
          });
        }
      }
    }
  } catch (syncErr) {
    console.warn('⚠️ PaymentTransaction background sync note:', syncErr.message);
  }

  const query = {};

  if (provider && provider !== 'all') {
    query.provider = provider.toUpperCase();
  }

  if (status && status !== 'all') {
    const upper = status.toUpperCase();
    if (upper === 'REFUNDED') {
      query.$or = [
        { transactionId: { $regex: '^REFUND-', $options: 'i' } },
        { 'metadata.type': 'refund' },
        { 'rawResponse.refunded': true }
      ];
    } else {
      query.status = upper;
    }
  }

  // Date Range Filtering (Full day bounds)
  if (startDate || endDate) {
    query.createdAt = {};
    if (startDate) {
      const sd = new Date(startDate);
      if (!isNaN(sd.getTime())) {
        sd.setHours(0, 0, 0, 0);
        query.createdAt.$gte = sd;
      }
    }
    if (endDate) {
      const ed = new Date(endDate);
      if (!isNaN(ed.getTime())) {
        ed.setHours(23, 59, 59, 999);
        query.createdAt.$lte = ed;
      }
    }
    if (Object.keys(query.createdAt).length === 0) delete query.createdAt;
  }

  // Comprehensive Search across Transaction ID, Receipt, Phone, and Order
  if (search && search.trim()) {
    const trimmed = search.trim();
    const searchRegex = { $regex: trimmed, $options: 'i' };
    const searchConditions = [
      { transactionId: searchRegex },
      { idempotencyKey: searchRegex },
      { mpesaReceiptNumber: searchRegex },
      { mpesaReceipt: searchRegex },
      { phoneNumber: searchRegex },
      { phone: searchRegex }
    ];

    // Find any matching orders by orderNumber, phone, or customer name
    try {
      const matchingOrders = await Order.find({
        $or: [
          { orderNumber: searchRegex },
          { 'contact.name': searchRegex },
          { 'contact.phone': searchRegex },
          { 'shippingAddress.phone': searchRegex },
          { 'shippingAddress.firstName': searchRegex }
        ]
      }).select('_id').lean();

      if (matchingOrders.length > 0) {
        searchConditions.push({ order: { $in: matchingOrders.map(o => o._id) } });
      }
    } catch (_) { }

    if (query.$or) {
      query.$and = [{ $or: query.$or }, { $or: searchConditions }];
      delete query.$or;
    } else {
      query.$or = searchConditions;
    }
  }

  const [transactionsRaw, totalCount] = await Promise.all([
    PaymentTransaction.find(query)
      .populate('order', 'orderNumber total contact shippingAddress paymentMethod paymentStatus fulfillmentStatus receipt createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .lean(),
    PaymentTransaction.countDocuments(query)
  ]);

  // Transform and enrich each row with clear flow states and reconciliation checks
  const transactions = transactionsRaw.map(tx => {
    const isRefund = tx.transactionId?.startsWith('REFUND-') ||
      tx.metadata?.type === 'refund' ||
      tx.rawResponse?.refunded === true;

    const ord = tx.order || {};
    const ordTotal = Number(ord.total) || 0;
    const isMatched = Boolean(ord.orderNumber);

    // Compute status flow
    let displayStatus = 'PENDING';
    if (isRefund) {
      displayStatus = 'REFUNDED';
    } else if (tx.status === 'SUCCESS') {
      displayStatus = isMatched ? 'MATCHED' : 'VERIFIED';
    } else if (tx.status === 'FAILED' || tx.status === 'CANCELLED') {
      displayStatus = 'FAILED';
    } else if (tx.status === 'RECONCILIATION_REQUIRED' || tx.reconciliationState === 'REVIEW') {
      displayStatus = 'UNMATCHED';
    }

    // Reconciliation state: Matched / Unmatched / Needs review
    let reconciliation = 'UNMATCHED';
    let reconciliationReason = '';

    if (isRefund) {
      reconciliation = 'MATCHED';
    } else if (isMatched) {
      if (tx.status === 'SUCCESS' && Math.abs(tx.amount - ordTotal) > 0.01 && ordTotal > 0) {
        reconciliation = 'REVIEW';
        reconciliationReason = `Amount paid (KES ${tx.amount.toLocaleString()}) differs from order total (KES ${ordTotal.toLocaleString()})`;
      } else if (tx.reconciliationState && !['NONE', 'SETTLED'].includes(tx.reconciliationState)) {
        reconciliation = 'REVIEW';
        reconciliationReason = tx.reconciliationNote || 'Reconciliation flag set on transaction';
      } else {
        reconciliation = 'MATCHED';
      }
    } else if (tx.status === 'SUCCESS') {
      reconciliation = 'UNMATCHED';
      reconciliationReason = 'Payment verified but no order linked';
    }

    return {
      ...tx,
      orderNumber: ord.orderNumber || tx.metadata?.orderNumber || null,
      orderId: ord._id || null,
      orderTotal: ordTotal,
      payerPhone: tx.phoneNumber || tx.phone || ord.contact?.phone || ord.shippingAddress?.phone || '—',
      receiptCode: tx.mpesaReceiptNumber || tx.transactionId || '—',
      type: isRefund ? 'refund' : 'payment',
      displayStatus,
      reconciliation,
      reconciliationReason,
      hasReceipt: Boolean(ord.receipt?.receiptNumber || (tx.status === 'SUCCESS' && isMatched))
    };
  });

  // Aggregate metrics
  const totalVolume = await PaymentTransaction.aggregate([
    { $match: { status: 'SUCCESS' } },
    { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }
  ]);

  const mpesaVolume = await PaymentTransaction.aggregate([
    { $match: { provider: 'MPESA', status: 'SUCCESS' } },
    { $group: { _id: null, total: { $sum: '$amount' } } }
  ]);

  const stripeVolume = await PaymentTransaction.aggregate([
    { $match: { provider: 'STRIPE', status: 'SUCCESS' } },
    { $group: { _id: null, total: { $sum: '$amount' } } }
  ]);

  res.json({
    success: true,
    data: {
      transactions,
      pagination: {
        total: totalCount,
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(totalCount / limitNum)
      },
      metrics: {
        totalProcessed: totalVolume[0]?.total || 0,
        successfulCount: totalVolume[0]?.count || 0,
        mpesaVolume: mpesaVolume[0]?.total || 0,
        stripeVolume: stripeVolume[0]?.total || 0
      }
    }
  });
});

// @desc    Get single transaction by ID
// @route   GET /api/admin/transactions/:id
export const getTransactionById = asyncHandler(async (req, res) => {
  const transaction = await PaymentTransaction.findById(req.params.id)
    .populate('order', 'orderNumber total items shippingAddress createdAt paymentStatus fulfillmentStatus')
    .lean();

  if (!transaction) {
    res.status(404);
    throw new Error('Transaction record not found');
  }

  res.json({ success: true, data: transaction });
});

// @desc    Manually settle a payment issue or reconcile an order
// @route   POST /api/admin/transactions/settle
export const settlePaymentIssue = asyncHandler(async (req, res) => {
  const { orderIdentifier, transactionId, receiptCode, amount, provider = 'MPESA', note } = req.body;

  if (!orderIdentifier && !transactionId) {
    res.status(400);
    throw new Error('Please provide an Order Number / ID or a Transaction ID to settle');
  }

  let order = null;
  let tx = null;

  // 1. If transactionId is passed (e.g. from existing transaction row)
  if (transactionId) {
    tx = await PaymentTransaction.findById(transactionId);
    if (!tx) {
      tx = await PaymentTransaction.findOne({ transactionId });
    }
    if (tx && tx.order) {
      order = await Order.findById(tx.order);
    }
  }

  // 2. If orderIdentifier is passed (e.g., "1042" or "RND-1042" or ObjectId)
  if (!order && orderIdentifier) {
    const cleanId = orderIdentifier.trim();
    if (cleanId.match(/^[0-9a-fA-F]{24}$/)) {
      order = await Order.findById(cleanId);
    }
    if (!order) {
      order = await Order.findOne({
        $or: [
          { orderNumber: cleanId },
          { orderNumber: cleanId.replace(/^RND-|^RF-/i, '') },
          { orderNumber: `RND-${cleanId}` }
        ]
      });
    }
  }

  if (!order && !tx) {
    res.status(404);
    throw new Error('No matching order or transaction found with provided details');
  }

  const finalReceipt = (receiptCode || tx?.transactionId || `MANUAL-${Date.now().toString().slice(-6)}`).toUpperCase().trim();
  const settleAmount = Number(amount) || (order ? order.total : tx ? tx.amount : 0);

  // Rule: Check for duplicate M-Pesa receipt code across different orders
  if (receiptCode) {
    const existingDuplicate = await PaymentTransaction.findOne({
      $or: [
        { transactionId: finalReceipt },
        { mpesaReceiptNumber: finalReceipt }
      ],
      status: 'SUCCESS',
      ...(order ? { order: { $ne: order._id } } : {})
    });
    if (existingDuplicate) {
      res.status(409);
      throw new Error(`Duplicate M-Pesa code: Receipt ${finalReceipt} has already been recorded on another transaction.`);
    }
  }

  // Rule: Compare amount paid to order total. If they differ, flag as needs review
  const amountMismatch = order && Number(order.total) > 0 && Math.abs(settleAmount - Number(order.total)) > 0.01;

  // Update or create PaymentTransaction
  if (!tx && order) {
    tx = await PaymentTransaction.findOne({ transactionId: finalReceipt, provider });
    if (!tx) {
      tx = new PaymentTransaction({
        order: order._id,
        orderId: order._id,
        provider: provider.toUpperCase(),
        transactionId: finalReceipt,
        mpesaReceiptNumber: finalReceipt,
        phoneNumber: order.contact?.phone || order.shippingAddress?.phone || null,
        amount: settleAmount,
        currency: 'KES',
        status: amountMismatch ? 'RECONCILIATION_REQUIRED' : 'SUCCESS',
        reconciliationState: amountMismatch ? 'AMOUNT_MISMATCH' : 'NONE',
        reconciliationNote: amountMismatch
          ? `Settled amount KES ${settleAmount} does not match order total KES ${order.total}`
          : null,
        metadata: {
          settledManually: true,
          settledBy: req.user?.name || req.user?.email || 'Admin',
          settledAt: new Date(),
          auditNote: note || 'Payment manually settled by admin'
        },
        processedAt: new Date()
      });
    }
  }

  if (tx) {
    tx.status = amountMismatch ? 'RECONCILIATION_REQUIRED' : 'SUCCESS';
    tx.reconciliationState = amountMismatch ? 'AMOUNT_MISMATCH' : 'NONE';
    if (amountMismatch) {
      tx.reconciliationNote = `Settled amount KES ${settleAmount} does not match order total KES ${order?.total}`;
    }
    tx.amount = settleAmount;
    tx.transactionId = finalReceipt;
    tx.processedAt = new Date();
    tx.metadata = {
      ...(tx.metadata || {}),
      settledManually: true,
      settledBy: req.user?.name || req.user?.email || 'Admin',
      settledAt: new Date(),
      auditNote: note || 'Payment manually settled by admin'
    };
    if (order && !tx.order) {
      tx.order = order._id;
    }
    await tx.save();
  }

  // Update Order if associated
  if (order) {
    order.paymentStatus = amountMismatch ? 'partially_paid' : 'paid';
    order.transactionId = finalReceipt;
    order.paidAt = new Date();
    if (order.orderStatus === 'pending' || order.orderStatus === 'cancelled') {
      order.orderStatus = 'processing';
    }
    if (note) {
      order.notes = order.notes ? `${order.notes} | Manual Settle: ${note}` : `Manual Settle: ${note}`;
    }
    await order.save();
  }

  await logActivity(
    req,
    'PAYMENT_MANUAL_SETTLE',
    `Manually settled payment for ${order ? `Order #${order.orderNumber}` : `Transaction ${finalReceipt}`} (KES ${settleAmount.toLocaleString()})`,
    order?._id?.toString() || tx?._id?.toString(),
    { actionCategory: 'financial' }
  );

  res.json({
    success: true,
    message: `Payment successfully settled for ${order ? `Order #${order.orderNumber}` : finalReceipt}`,
    data: {
      order,
      transaction: tx
    }
  });
});

// @desc    Live query Safaricom / Provider gateway for a transaction
// @route   POST /api/admin/transactions/:id/query-gateway
export const queryTransactionGateway = asyncHandler(async (req, res) => {
  const tx = await PaymentTransaction.findById(req.params.id);
  if (!tx) {
    res.status(404);
    throw new Error('Transaction record not found');
  }

  if (tx.provider !== 'MPESA') {
    return res.status(400).json({
      success: false,
      message: 'Gateway live query is currently only supported for Safaricom M-Pesa'
    });
  }

  const checkoutRequestId = tx.idempotencyKey || tx.transactionId;
  if (!checkoutRequestId || !checkoutRequestId.startsWith('ws_CO_')) {
    return res.status(400).json({
      success: false,
      message: 'No valid Safaricom CheckoutRequestID found for this transaction'
    });
  }

  try {
    const { queryMpesaStkStatusService } = await import('../services/mpesaService.js');
    const response = await queryMpesaStkStatusService(checkoutRequestId);

    tx.rawResponse = { ...(tx.rawResponse || {}), queryResult: response };
    tx.lastQueriedAt = new Date();

    if (response.ResultCode === 0 || response.ResultCode === '0') {
      tx.status = 'SUCCESS';
      tx.processedAt = new Date();
      if (tx.order) {
        await Order.findByIdAndUpdate(tx.order, {
          paymentStatus: 'paid',
          paidAt: new Date()
        });
      }
    } else if (response.ResultCode !== 1032 && response.ResultCode !== '1032') {
      tx.status = 'FAILED';
    }

    await tx.save();

    res.json({
      success: true,
      message: `Gateway queried: ${response.ResultDesc || 'Status updated'}`,
      data: tx
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: `Failed to query Safaricom gateway: ${err.message}`
    });
  }
});

// @desc    Get unsettled payments & pending checkout drop-offs
// @route   GET /api/admin/transactions/unsettled
export const getUnsettledPayments = asyncHandler(async (req, res) => {
  const [pendingOrders, pendingTransactions, failedTransactions] = await Promise.all([
    Order.find({ paymentStatus: { $in: ['pending', 'failed'] } })
      .sort({ createdAt: -1 })
      .limit(15)
      .select('orderNumber total paymentMethod createdAt customer shippingAddress paymentStatus')
      .lean(),
    PaymentTransaction.find({ status: 'PENDING' })
      .sort({ createdAt: -1 })
      .limit(15)
      .populate('order', 'orderNumber total shippingAddress')
      .lean(),
    PaymentTransaction.find({ status: 'FAILED' })
      .sort({ createdAt: -1 })
      .limit(10)
      .populate('order', 'orderNumber total shippingAddress')
      .lean()
  ]);

  res.json({
    success: true,
    data: {
      pendingOrders,
      pendingTransactions,
      failedTransactions,
      totalUnsettledCount: pendingOrders.length + pendingTransactions.length
    }
  });
});

// @desc    Order payments ledger: every order with its payment state (paid, partial, pending, expired, refunded).
//          Orders are never removed from this view; unpaid/expired ones stay listed for the full history.
// @route   GET /api/admin/ledger
export const getOrderPaymentsLedger = asyncHandler(async (req, res) => {
  const { search, state = 'all', page = 1, limit = 20, startDate, endDate } = req.query;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));

  const query = {};
  switch (state) {
    case 'paid':
      query.paymentStatus = 'paid';
      break;
    case 'partial':
      query.paymentStatus = 'partially_paid';
      break;
    case 'pending':
      query.paymentStatus = { $in: ['pending', 'payment_reported'] };
      query.orderStatus = { $ne: 'cancelled' };
      break;
    case 'expired':
      query.$or = [{ paymentStatus: { $in: ['expired', 'failed'] } }, { orderStatus: 'cancelled', paymentStatus: { $nin: ['refunded', 'paid'] } }];
      break;
    case 'refunded':
      query.paymentStatus = 'refunded';
      break;
    default:
      break;
  }

  if (startDate || endDate) {
    query.createdAt = {};
    if (startDate) {
      const d = new Date(startDate);
      if (!isNaN(d)) { d.setHours(0, 0, 0, 0); query.createdAt.$gte = d; }
    }
    if (endDate) {
      const d = new Date(endDate);
      if (!isNaN(d)) { d.setHours(23, 59, 59, 999); query.createdAt.$lte = d; }
    }
    if (!Object.keys(query.createdAt).length) delete query.createdAt;
  }

  if (search && String(search).trim()) {
    const rx = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const searchOr = [
      { orderNumber: rx },
      { 'contact.name': rx },
      { 'contact.phone': rx },
      { 'shippingAddress.phone': rx },
      { 'shippingAddress.firstName': rx },
      { 'paymentConfirmations.mpesaCode': rx },
      { 'paymentConfirmation.mpesaCode': rx },
      { 'receipt.receiptNumber': rx }
    ];
    query.$and = [...(query.$and || []), { $or: searchOr }];
  }

  const [orders, total, collected] = await Promise.all([
    Order.find(query)
      .select('orderNumber createdAt total totalPaid outstandingBalance paymentMethod paymentStatus orderStatus contact shippingAddress paymentConfirmations paymentConfirmation receipt')
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    Order.countDocuments(query),
    Order.aggregate([
      { $match: { paymentStatus: { $in: ['paid', 'partially_paid'] } } },
      { $group: { _id: '$paymentStatus', amount: { $sum: { $ifNull: ['$totalPaid', '$total'] } }, count: { $sum: 1 } } }
    ])
  ]);

  const rows = orders.map((o) => {
    const codes = [
      ...(o.paymentConfirmations || []).map((c) => c.mpesaCode),
      o.paymentConfirmation?.mpesaCode
    ].filter(Boolean);
    const paid = Number(o.totalPaid) || (o.paymentStatus === 'paid' ? Number(o.total) : 0);
    return {
      _id: o._id,
      orderNumber: o.orderNumber,
      createdAt: o.createdAt,
      customerName: o.contact?.name || [o.shippingAddress?.firstName, o.shippingAddress?.lastName].filter(Boolean).join(' ') || 'Guest',
      phone: o.contact?.phone || o.shippingAddress?.phone || '',
      method: o.paymentMethod,
      total: Number(o.total) || 0,
      paid,
      balance: Math.max(0, (Number(o.total) || 0) - paid),
      paymentStatus: o.paymentStatus,
      orderStatus: o.orderStatus,
      mpesaCodes: [...new Set(codes)],
      receiptNumber: o.receipt?.receiptNumber || '',
      canDownloadReceipt: paid > 0 || Boolean(o.receipt?.receiptNumber)
    };
  });

  const sum = (s) => collected.find((c) => c._id === s) || { amount: 0, count: 0 };
  res.json({
    success: true,
    data: {
      rows,
      pagination: { total, page: pageNum, pages: Math.ceil(total / limitNum) },
      metrics: {
        collected: sum('paid').amount + sum('partially_paid').amount,
        paidCount: sum('paid').count,
        partialCount: sum('partially_paid').count,
        partialOutstanding: 0
      }
    }
  });
});
