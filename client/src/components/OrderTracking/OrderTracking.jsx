// components/OrderTracking/OrderTracking.jsx — Highland Coffee Order Tracking Hub
import React, { useState, useEffect, useContext } from 'react';
import { useParams, useNavigate, useLocation, Link } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { getAdminWhatsAppNumber } from '../../utils/whatsappHelper';
import { saveRecentOrder } from '../../utils/recentOrdersHelper';
import { motion, AnimatePresence } from 'framer-motion';
import {
    FaBox, FaTruck, FaCheckCircle, FaClock, FaMapMarkerAlt,
    FaCalendarAlt, FaChevronLeft, FaPhoneAlt, FaFileAlt,
    FaHistory, FaSync, FaCoffee, FaWarehouse,
    FaCopy, FaCheck, FaShieldAlt, FaWhatsapp, FaReceipt,
    FaExclamationTriangle, FaMobileAlt
} from 'react-icons/fa';
import { payOrder } from '../../api/api';
import { resolveReceiptIdentifiers } from '../../utils/receiptHelper';
import './OrderTracking.css';

const OrderTracking = () => {
    const { id } = useParams();
    const navigate = useNavigate();
    const location = useLocation();
    const { showNotification, token, publicSettings } = useContext(AppContext);

    const paybillNumber = publicSettings?.payment?.paybillNumber || '516600';
    const paybillAccount = publicSettings?.payment?.paybillAccount || publicSettings?.payment?.mpesaPaybillAccount || '934558';

    const searchParams = new URLSearchParams(location.search);
    const accessToken = searchParams.get('token') || location.state?.accessToken || '';
    const lookupPhone = searchParams.get('phone') || location.state?.lookupPhone || (() => {
        try {
            const raw = sessionStorage.getItem('rf_checkout_payment_state_v1');
            return raw ? (JSON.parse(raw)?.phone || '') : '';
        } catch { return ''; }
    })();

    const [order, setOrder] = useState(location.state?.order || null);
    const [loading, setLoading] = useState(!location.state?.order);
    const [lastUpdated, setLastUpdated] = useState(new Date());
    const [copiedTracking, setCopiedTracking] = useState(false);
    const [copiedAccount, setCopiedAccount] = useState(false);
    const [copiedOrderNum, setCopiedOrderNum] = useState(false);
    const [showReportForm, setShowReportForm] = useState(false);
    const [reportMpesaCode, setReportMpesaCode] = useState('');
    const [reportNotes, setReportNotes] = useState('');
    const [submittingReport, setSubmittingReport] = useState(false);
    const [reportSuccess, setReportSuccess] = useState(false);
    const [confirmingDelivery, setConfirmingDelivery] = useState(false);
    const [stkPhone, setStkPhone] = useState('');
    const [stkState, setStkState] = useState('idle'); // 'idle' | 'sending' | 'waiting' | 'error'
    const [stkMessage, setStkMessage] = useState('');

    // Derived states available across all hooks and effects
    const isCancelled = Boolean(order && (order.status === 'cancelled' || order.orderStatus === 'cancelled'));
    const isPaid = Boolean(order && !isCancelled && (
        order.paymentStatus === 'paid' ||
        order.status === 'paid' ||
        order.status === 'fulfilled' ||
        (order.totalPaid > 0 && order.totalPaid >= (order.total || 1))
    ));
    const isExpired = Boolean(order && !isCancelled && (order.paymentStatus === 'expired' || (order.orderStatus === 'cancelled' && order.cancellationReason?.toLowerCase().includes('expired'))));
    const isReported = Boolean(order && !isCancelled && !isPaid && (order.paymentStatus === 'payment_reported' || order.paymentReporting?.reported || reportSuccess));
    const rejectionCount = Number(order?.paymentReporting?.rejectionCount || 0);
    const maxCodeAttempts = Number(order?.paymentReporting?.maxAttempts || 3);
    const attemptsRemaining = Math.max(0, maxCodeAttempts - rejectionCount);
    const lastRejectedCode = order?.paymentReporting?.lastRejectedCode || null;
    const lastRejectionReason = order?.paymentReporting?.lastRejectionReason || null;
    const hasRejectedCode = Boolean(order && !isCancelled && !isReported && lastRejectedCode);
    const isPaybill = order?.paymentMethod === 'paybill';
    const isCod = order?.paymentMethod === 'cod';
    const isPartial = Boolean(order && !isCancelled && order.paymentStatus === 'partially_paid');
    const isPaymentFailed = Boolean(order && !isCancelled && !isPaid && order.paymentStatus === 'failed');
    const isPaybillUnpaid = Boolean(order && !isCancelled && isPaybill && !isPaid && !isExpired);
    const isStkUnpaid = Boolean(order && !isCancelled && !isExpired && !isPaid && !isPaybill && !isCod);
    const isUnpaidOrder = isPaybillUnpaid || isStkUnpaid;
    const fStatus = order?.fulfillmentStatus || 'unfulfilled';

    const handleConfirmDelivery = async () => {
        if (!order) return;
        if (!window.confirm(`Has order #${order.orderNumber} arrived at your delivery address?`)) return;
        setConfirmingDelivery(true);
        try {
            const targetId = order._id || order.orderNumber;
            const res = await fetch(`/api/orders/track/${targetId}/confirm-delivery`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XMLHttpRequest'
                }
            });
            const data = await res.json();
            if (data.success) {
                showNotification(data.message || 'Package delivery confirmed! Thank you.', 'success');
                fetchOrderDetails(false);
            } else {
                showNotification(data.message || 'Confirmation failed', 'error');
            }
        } catch {
            showNotification('Network error confirming delivery', 'error');
        } finally {
            setConfirmingDelivery(false);
        }
    };

    const handleCopyTracking = () => {
        if (!order?.trackingNumber) return;
        navigator.clipboard.writeText(order.trackingNumber);
        setCopiedTracking(true);
        setTimeout(() => setCopiedTracking(false), 2000);
    };

    const handleCopyAccount = () => {
        navigator.clipboard.writeText(paybillAccount);
        setCopiedAccount(true);
        setTimeout(() => setCopiedAccount(false), 2000);
    };

    const handleCopyOrderNumber = () => {
        if (!order?.orderNumber) return;
        navigator.clipboard.writeText(order.orderNumber);
        setCopiedOrderNum(true);
        setTimeout(() => setCopiedOrderNum(false), 2000);
    };

    const handleReportPayment = async (e) => {
        e?.preventDefault();
        if (!order) return;
        const cleanCode = (reportMpesaCode || '').trim();
        if (!cleanCode) {
            showNotification('Please enter your M-Pesa Confirmation Code (e.g. QKH7123456)', 'error');
            return;
        }
        setSubmittingReport(true);
        try {
            const targetId = order._id || order.orderNumber;
            const res = await fetch(`/api/orders/${targetId}/report-payment`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Requested-With': 'XMLHttpRequest',
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    ...(accessToken ? { 'X-Order-Access-Token': accessToken } : {})
                },
                body: JSON.stringify({
                    mpesaCode: reportMpesaCode,
                    customerPhone: order.shippingAddress?.phone || order.contact?.phone || lookupPhone || '',
                    notes: reportNotes
                })
            });
            const data = await res.json();
            if (data.success) {
                setReportSuccess(true);
                setShowReportForm(false);
                setReportMpesaCode('');
                showNotification('Payment reported successfully! Awaiting verification.', 'success');
                setOrder(prev => {
                    if (!prev) return prev;
                    return {
                        ...prev,
                        paymentStatus: data.data?.paymentStatus || 'payment_reported',
                        paymentReporting: {
                            ...(prev.paymentReporting || {}),
                            reported: true,
                            mpesaCode: cleanCode,
                            reportedAt: new Date().toISOString(),
                            lastRejectedCode: null,
                            lastRejectionReason: null
                        }
                    };
                });
                fetchOrderDetails(false);
            } else {
                showNotification(data.message || 'Failed to submit payment report', 'error');
            }
        } catch {
            showNotification('Network error while reporting payment', 'error');
        } finally {
            setSubmittingReport(false);
        }
    };

    // Sync local form/STK state whenever live order updates arrive (e.g. admin rejects code or confirms payment)
    useEffect(() => {
        if (!order) return;
        const candidatePhone = order.contact?.phone || order.shippingAddress?.phone || lookupPhone || '';
        if (candidatePhone && !stkPhone && !candidatePhone.includes('*')) {
            setStkPhone(candidatePhone);
        }
        if (order.paymentStatus === 'paid' || order.status === 'paid') {
            setStkState('idle');
            setStkMessage('');
        }
        if (order.paymentStatus !== 'payment_reported' && order.paymentReporting?.reported === false) {
            setReportSuccess(false);
            if (order.paymentReporting?.lastRejectedCode) {
                setShowReportForm(true);
            }
        }
    }, [order, lookupPhone]); // eslint-disable-line react-hooks/exhaustive-deps

    const handlePayViaStkPrompt = async (e) => {
        e?.preventDefault();
        if (!order) return;
        const cleanPhone = stkPhone.trim();
        if (!cleanPhone) {
            setStkState('error');
            setStkMessage('Enter the Safaricom M-Pesa phone number to receive the prompt.');
            return;
        }
        setStkState('sending');
        setStkMessage('');
        try {
            const idempotencyKey =
                typeof crypto !== 'undefined' && crypto.randomUUID
                    ? crypto.randomUUID()
                    : `ot-stk-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
            const authPhone = order.contact?.phone || order.shippingAddress?.phone || lookupPhone || cleanPhone;
            await payOrder(
                order._id || order.orderNumber,
                {
                    phoneNumber: cleanPhone,
                    phone: authPhone,
                    orderNumber: order.orderNumber,
                    token: accessToken || undefined
                },
                {
                    headers: {
                        'Idempotency-Key': idempotencyKey,
                        ...(accessToken ? { 'X-Order-Access-Token': accessToken } : {})
                    }
                }
            );
            setStkState('waiting');
            setStkMessage(`Check your phone (${cleanPhone}) for the M-Pesa PIN prompt. This page will update automatically as soon as payment completes.`);
        } catch (err) {
            setStkState('error');
            setStkMessage(err?.response?.data?.message || 'Could not send M-Pesa prompt. Please check the number and try again.');
        }
    };

    // 1. Initial fetch
    useEffect(() => {
        fetchOrderDetails(true);
    }, [id]);

    // 2. REAL-TIME SERVER-SENT EVENTS (SSE) STREAM
    // Receives updates from the server instantly the millisecond an admin confirms payment
    useEffect(() => {
        if (!id) return;
        const qs = new URLSearchParams();
        if (accessToken) qs.set('token', accessToken);
        if (lookupPhone) qs.set('phone', lookupPhone);
        const streamUrl = `/api/orders/track/${encodeURIComponent(id)}/live${qs.toString() ? `?${qs.toString()}` : ''}`;

        let eventSource = null;
        try {
            eventSource = new EventSource(streamUrl, { withCredentials: true });

            eventSource.onmessage = (event) => {
                try {
                    const payload = JSON.parse(event.data);
                    if (payload?.data) {
                        setOrder(payload.data);
                        saveRecentOrder(payload.data, accessToken);
                        setLastUpdated(new Date());
                    }
                } catch (e) {
                    // Ignore heartbeat comments
                }
            };

            eventSource.onerror = () => {
                // EventSource auto-retries in the background; fallback polling handles in the meantime
            };
        } catch (err) {
            console.warn('SSE stream not available, relying on fast polling:', err);
        }

        return () => {
            if (eventSource) {
                eventSource.close();
            }
        };
    }, [id, accessToken, lookupPhone]);

    // 3. FAST ADAPTIVE POLLING & TAB VISIBILITY SYNC (Fallback)
    useEffect(() => {
        const orderFulfillment = order?.fulfillmentStatus || 'unfulfilled';
        if (orderFulfillment === 'delivered') return;

        const orderIsPaid = Boolean(
            order && (
                order.paymentStatus === 'paid' ||
                order.status === 'paid' ||
                order.status === 'fulfilled' ||
                (order.totalPaid > 0 && order.totalPaid >= (order.total || 1))
            )
        );

        // Poll every 3 seconds for active pending/unfulfilled orders, or 8s if paid
        const pollMs = (!orderIsPaid || orderFulfillment !== 'delivered') ? 3000 : 8000;
        const pollInterval = setInterval(() => {
            fetchOrderDetails(false);
        }, pollMs);

        // Instant refresh when user switches back to this tab
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                fetchOrderDetails(false);
            }
        };

        const handleFocus = () => {
            fetchOrderDetails(false);
        };

        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('focus', handleFocus);

        return () => {
            clearInterval(pollInterval);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('focus', handleFocus);
        };
    }, [id, order?.fulfillmentStatus, order?.paymentStatus, order?.status, order?.totalPaid]);

    const fetchOrderDetails = async (isInitial = false) => {
        try {
            if (isInitial && !order) setLoading(true);
            const qs = new URLSearchParams();
            if (accessToken) qs.set('token', accessToken);
            if (lookupPhone) qs.set('phone', lookupPhone);
            const queryStr = qs.toString() ? `?${qs.toString()}` : '';

            const response = await fetch(`/api/orders/track/${encodeURIComponent(id)}${queryStr}`, {
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
                    ...(accessToken ? { 'X-Order-Access-Token': accessToken } : {})
                }
            });

            if (!response.ok) throw new Error('Order not found');

            const result = await response.json();
            if (result.success) {
                setOrder(result.data);
                saveRecentOrder(result.data, accessToken);
                setLastUpdated(new Date());
            }
        } catch (error) {
            console.error('Fetch order error:', error);
            if (isInitial && !order) {
                showNotification('Order not found. Please verify your tracking code.', 'error');
                navigate(`/track-order?code=${encodeURIComponent(id)}`, {
                    state: { trackingNumber: id }
                });
            }
        } finally {
            if (isInitial) setLoading(false);
        }
    };

    const getStatusIcon = (status) => {
        const s = status?.toLowerCase();
        if (s === 'confirmed' || s === 'unfulfilled') return <FaCheckCircle />;
        if (s === 'processing' || s === 'packed') return <FaWarehouse />;
        if (s === 'shipped') return <FaTruck />;
        if (s === 'delivered' || s === 'arrived') return <FaBox />;
        if (s === 'returned') return <FaHistory />;
        return <FaClock />;
    };

    const getStatusLabel = (status) => {
        if (!status) return 'Unknown';
        const s = status.toLowerCase();
        if (s === 'unfulfilled') return 'Confirmed';
        if (s === 'packed') return 'Roasting & Packaging';
        if (s === 'shipped') return 'Out for Delivery';
        if (s === 'delivered') return 'Delivered';
        return s.charAt(0).toUpperCase() + s.slice(1);
    };

    if (loading) {
        return (
            <div className="tracking-loader-screen">
                <motion.div
                    className="coffee-loader"
                    animate={{ scale: [1, 1.1, 1], rotate: [0, 5, -5, 0] }}
                    transition={{ duration: 2, repeat: Infinity }}
                >
                    <FaCoffee />
                </motion.div>
                <p>Syncing highland roast tracking...</p>
            </div>
        );
    }

    if (!order) return null;

    const whatsappNumber = getAdminWhatsAppNumber(publicSettings);

    const customerFullName = order.contact?.name ||
        (order.shippingAddress?.firstName ? `${order.shippingAddress.firstName} ${order.shippingAddress.lastName || ''}`.trim() : '') ||
        order.user?.name ||
        'Coffee Lover';
    const customerFirstName = customerFullName.split(' ')[0] || 'Valued Customer';

    const rawReceipt = order.receipt?.receiptNumber || '';
    const { cleanReceiptNo } = resolveReceiptIdentifiers(order);

    const receiptUrl = `/api/orders/${order._id || order.orderNumber}/receipt${accessToken ? `?token=${encodeURIComponent(accessToken)}` : ''}`;

    const deliveryTown = order.shipping?.town || order.shippingAddress?.town || 'Bomet Town';
    const deliveryCounty = order.shipping?.county || order.shippingAddress?.county || 'Bomet';

    // Step configuration
    let progressSteps = [];
    let currentStatusIndex = 0;

    if (isPaybill && !isPaid) {
        progressSteps = [
            { id: 'placed', label: 'Order Placed', icon: <FaCoffee />, desc: 'Fresh beans reserved' },
            {
                id: 'awaiting_payment',
                label: isReported ? 'Payment Reported' : hasRejectedCode ? 'Action Required' : isPartial ? 'Partially Paid' : 'Awaiting Payment',
                icon: <FaClock />,
                desc: isReported ? 'Verifying DTB transaction' : hasRejectedCode ? 'Update code or pay via prompt' : isPartial ? 'Balance outstanding' : 'M-Pesa Paybill transfer'
            },
            { id: 'roasting', label: 'Roasting & Packaging', icon: <FaWarehouse />, desc: 'Starts upon payment' },
            { id: 'shipping', label: 'Out for Delivery', icon: <FaTruck />, desc: 'Highland courier dispatch' },
            { id: 'delivered', label: 'Delivered', icon: <FaBox />, desc: 'Arrived at your door' }
        ];
        currentStatusIndex = 1;
    } else if (isStkUnpaid) {
        progressSteps = [
            { id: 'placed', label: 'Order Created', icon: <FaCoffee />, desc: 'Awaiting M-Pesa payment' },
            {
                id: 'awaiting_payment',
                label: isPaymentFailed ? 'Payment Not Completed' : 'Awaiting M-Pesa Payment',
                icon: isPaymentFailed ? <FaExclamationTriangle /> : <FaClock />,
                desc: isPaymentFailed ? 'M-Pesa prompt cancelled or failed' : 'Complete M-Pesa PIN prompt'
            },
            { id: 'roasting', label: 'Roasting & Packaging', icon: <FaWarehouse />, desc: 'Starts upon payment' },
            { id: 'shipping', label: 'Out for Delivery', icon: <FaTruck />, desc: 'Highland courier dispatch' },
            { id: 'delivered', label: 'Delivered', icon: <FaBox />, desc: 'Arrived at your door' }
        ];
        currentStatusIndex = 1;
    } else if (isCod) {
        progressSteps = [
            { id: 'placed', label: 'Order Placed', icon: <FaCoffee />, desc: 'Logged & confirmed' },
            { id: 'roasting', label: 'Roasting & Packaging', icon: <FaWarehouse />, desc: 'Prepared at farm' },
            { id: 'shipping', label: 'Out for Delivery', icon: <FaTruck />, desc: 'En route with courier' },
            { id: 'delivered', label: 'Delivered', icon: <FaBox />, desc: 'Arrived at your door' },
            { id: 'collected', label: isPaid ? 'Payment Settled' : 'Payment on Delivery', icon: <FaCheckCircle />, desc: isPaid ? 'Verified by courier' : 'Pay cash upon arrival' }
        ];
        if (fStatus === 'delivered') {
            currentStatusIndex = isPaid ? 4 : 3;
        } else if (fStatus === 'shipped') {
            currentStatusIndex = 2;
        } else if (fStatus === 'packed') {
            currentStatusIndex = 1;
        } else {
            currentStatusIndex = 0;
        }
    } else {
        // Paid (M-Pesa STK, Card, or Verified Paybill)
        progressSteps = [
            { id: 'placed', label: 'Order Placed', icon: <FaCoffee />, desc: 'Highland beans reserved' },
            { id: 'verified', label: 'Payment Confirmed', icon: <FaCheckCircle />, desc: isPaid ? `Receipt #${cleanReceiptNo}` : 'Bank M-Pesa verified' },
            { id: 'roasting', label: 'Roasting & Packaging', icon: <FaWarehouse />, desc: 'Batch roasting in Bomet' },
            { id: 'shipping', label: 'Out for Delivery', icon: <FaTruck />, desc: 'Highland courier dispatch' },
            { id: 'delivered', label: 'Delivered', icon: <FaBox />, desc: 'Arrived at your door' }
        ];
        if (fStatus === 'delivered') {
            currentStatusIndex = 4;
        } else if (fStatus === 'shipped') {
            currentStatusIndex = 3;
        } else if (fStatus === 'packed') {
            currentStatusIndex = 2;
        } else {
            // Paid and confirmed — actively being roasted / packaged
            currentStatusIndex = 2;
        }
    }

    return (
        <div className="ot-hub-wrapper">
            {/* Top Navigation Bar */}
            <div className="ot-top-bar">
                <Link to="/" className="ot-nav-back">
                    <FaChevronLeft /> <span>Back to Shop</span>
                </Link>

                <div className="ot-top-bar-right">
                    <div className="ot-live-indicator" title="Connected to Rerendet Farm dispatch real-time stream">
                        <span className="ot-live-dot" />
                        <span>Live Dispatch Sync</span>
                    </div>

                    {isPaid && (
                        <a
                            href={receiptUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ot-quick-receipt-link"
                        >
                            <FaFileAlt /> <span>Official Receipt (PDF)</span>
                        </a>
                    )}
                </div>
            </div>

            {/* Main Hero Header */}
            <header className="ot-hub-hero">
                <div className="ot-hero-kicker">Rerendet Coffee · Bomet, Kenya</div>

                <div className="ot-hero-headline-row">
                    <div className="ot-hero-text">
                        <h1 className="ot-hero-greeting">
                            {isCancelled
                                ? `Order #${order.orderNumber} Cancelled`
                                : isExpired
                                    ? `Order #${order.orderNumber} Expired`
                                    : isPaid
                                        ? `Thank you, ${customerFirstName}! Your roast is in progress.`
                                        : isPaybillUnpaid
                                            ? `Thank you, ${customerFirstName}! Order Reserved.`
                                            : isStkUnpaid
                                                ? (isPaymentFailed ? 'M-Pesa Payment Not Completed' : 'Complete Your M-Pesa Payment')
                                                : `Thank you, ${customerFirstName}! Order Confirmed.`}
                        </h1>
                        <p className="ot-hero-sub">
                            {isCancelled
                                ? 'This order has been cancelled and fresh highland beans returned to roastery inventory.'
                                : isExpired
                                    ? 'The 24-hour reservation window expired. Beans have been released back to fresh inventory.'
                                    : isPaid
                                        ? 'Your payment is confirmed. Our roastmasters are batch-roasting and packing your fresh highland coffee in Bomet.'
                                        : isPaybillUnpaid
                                            ? `Your highland coffee is safely reserved. Complete your DTB Paybill payment below to initiate roasting.`
                                            : isStkUnpaid
                                                ? (isPaymentFailed
                                                    ? 'Your M-Pesa payment was cancelled or could not be completed. No money was deducted. Retry the M-Pesa prompt below to confirm your order.'
                                                    : 'Your order has not been paid yet. Complete the M-Pesa prompt below to confirm your order and begin roasting.')
                                                : 'Your cash on delivery order has been logged and is scheduled for farm preparation.'}
                        </p>
                    </div>

                    {/* Prominent Status Pill */}
                    <div className={`ot-hero-status-pill ${isCancelled ? 'cancelled' : isExpired ? 'expired' : isPaymentFailed ? 'cancelled' : isUnpaidOrder ? (isReported ? 'reported' : 'pending') : fStatus === 'delivered' ? 'delivered' : 'paid'}`}>
                        {isCancelled ? (
                            <><span>✕</span> Cancelled</>
                        ) : isExpired ? (
                            <><FaClock /> Reservation Expired</>
                        ) : isPaybillUnpaid ? (
                            isReported ? <><FaCheckCircle /> Verification In Progress</> : <><FaClock /> Awaiting Paybill Payment</>
                        ) : isStkUnpaid ? (
                            isPaymentFailed ? <><FaExclamationTriangle /> Payment Not Completed</> : <><FaClock /> Awaiting M-Pesa Payment</>
                        ) : fStatus === 'delivered' ? (
                            <><FaCheckCircle /> Package Delivered</>
                        ) : fStatus === 'shipped' ? (
                            <><FaTruck /> Out for Delivery</>
                        ) : (
                            <><FaCheckCircle /> Payment Confirmed</>
                        )}
                    </div>
                </div>

                {/* Meta Identifiers Bar */}
                <div className="ot-hero-meta-bar">
                    <div className="ot-meta-chip">
                        <span className="ot-meta-chip-label">ORDER</span>
                        <strong className="ot-meta-chip-val">#{order.orderNumber}</strong>
                    </div>

                    {order.trackingNumber && (
                        <button
                            type="button"
                            className="ot-meta-chip clickable"
                            onClick={handleCopyTracking}
                            title="Click to copy tracking code"
                        >
                            <span className="ot-meta-chip-label">TRACKING CODE</span>
                            <strong className="ot-meta-chip-val">{order.trackingNumber}</strong>
                            <span className="ot-chip-action">
                                {copiedTracking ? <span className="ot-copied-pill"><FaCheck /> Copied</span> : <FaCopy />}
                            </span>
                        </button>
                    )}

                    <div className="ot-meta-chip">
                        <FaMapMarkerAlt className="ot-chip-icon" />
                        <span>Delivery to <strong>{deliveryTown}, {deliveryCounty}</strong></span>
                    </div>

                    <div className="ot-meta-chip">
                        <FaCalendarAlt className="ot-chip-icon" />
                        <span>Est. 2–3 business days</span>
                    </div>
                </div>
            </header>

            {/* Cancelled Banner */}
            {isCancelled && (
                <div className="ot-alert-card danger">
                    <div className="ot-alert-icon">✕</div>
                    <div className="ot-alert-body">
                        <h3>Order Cancelled</h3>
                        <p>
                            {order.cancellationReason && order.cancellationReason !== 'other' && order.cancellationReason !== 'changed_mind'
                                ? `Order #${order.orderNumber} was cancelled (${order.cancellationReason.replace(/_/g, ' ')}).`
                                : `Order #${order.orderNumber} has been cancelled.`}
                            {order.paymentStatus === 'refunded' && ' If previously paid, your refund or store credit has been processed.'}
                        </p>
                        <div className="ot-alert-actions">
                            <Link to="/#coffee-shop" className="ot-btn primary">Browse Coffee Shop &amp; Reorder</Link>
                        </div>
                    </div>
                </div>
            )}

            {/* Expired Banner */}
            {isExpired && (
                <div className="ot-alert-card warning">
                    <div className="ot-alert-icon">⏳</div>
                    <div className="ot-alert-body">
                        <h3>Reservation Window Expired</h3>
                        <p>
                            This order was not settled within the 24-hour hold window. Reserved coffee bags have been returned to our fresh roastery stock.
                        </p>
                        <div className="ot-alert-actions">
                            <Link to="/#coffee-shop" className="ot-btn primary">Browse Fresh Coffee</Link>
                        </div>
                    </div>
                </div>
            )}

            {/* Dashboard Two-Column Grid */}
            <div className="ot-dashboard-grid">

                {/* Left / Primary Column */}
                <div className="ot-col-main">

                    {/* 1. Fulfillment Journey Card */}
                    {!isCancelled && !isExpired && (
                        <section className="ot-card ot-journey-card">
                            <div className="ot-card-header">
                                <div>
                                    <h2 className="ot-card-title">Roastery to Doorstep Journey</h2>
                                    <p className="ot-card-subtitle">Live fulfillment milestones from our estate in Bomet</p>
                                </div>
                                <span className="ot-journey-sync-badge">
                                    <span className="ot-sync-ping" /> Real-time
                                </span>
                            </div>

                            <div className="ot-stepper-flow">
                                {progressSteps.map((step, index) => {
                                    const isCompleted = index < currentStatusIndex || (!isUnpaidOrder && fStatus === 'delivered');
                                    const isActive = index === currentStatusIndex && !isExpired && (isUnpaidOrder || fStatus !== 'delivered');

                                    return (
                                        <div
                                            key={step.id}
                                            className={`ot-step-node ${isCompleted ? 'completed' : ''} ${isActive ? 'active' : ''}`}
                                        >
                                            <div className="ot-step-rail">
                                                <div className="ot-step-marker">
                                                    {isCompleted ? <FaCheck /> : step.icon}
                                                </div>
                                                {index < progressSteps.length - 1 && (
                                                    <div className="ot-step-track">
                                                        <div
                                                            className="ot-step-track-fill"
                                                            style={{ width: isCompleted ? '100%' : '0%' }}
                                                        />
                                                    </div>
                                                )}
                                            </div>
                                            <div className="ot-step-content">
                                                <div className="ot-step-name">{step.label}</div>
                                                <div className="ot-step-desc">{step.desc}</div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </section>
                    )}

                    {/* 2a. Unpaid M-Pesa STK Action Card (Zero DTB Paybill mention) */}
                    {isStkUnpaid && (
                        <section className="ot-card ot-paybill-action-card">
                            <div style={{ padding: '1.25rem 1.4rem' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', marginBottom: '0.6rem' }}>
                                    <FaMobileAlt size={18} style={{ color: '#D4AF37' }} />
                                    <h3 className="ot-card-title" style={{ margin: 0, fontSize: '1rem' }}>
                                        {isPaymentFailed ? 'Retry M-Pesa Payment' : 'Complete M-Pesa Payment'}
                                    </h3>
                                </div>
                                <p style={{ margin: '0 0 1rem', fontSize: '0.86rem', color: 'var(--text-muted, #64748B)', lineHeight: 1.5 }}>
                                    Enter your M-Pesa phone number to receive a fresh PIN prompt for <strong>KES {Number(order.total || 0).toLocaleString()}</strong>.
                                </p>
                                <form onSubmit={handlePayViaStkPrompt} style={{ display: 'flex', flexWrap: 'wrap', gap: '0.6rem', alignItems: 'center' }}>
                                    <input
                                        type="tel"
                                        value={stkPhone}
                                        onChange={(e) => setStkPhone(e.target.value)}
                                        placeholder="07XX XXX XXX"
                                        aria-label="M-Pesa phone number"
                                        style={{
                                            flex: '1 1 180px',
                                            padding: '0.7rem 0.9rem',
                                            borderRadius: '8px',
                                            border: '1px solid #CBD5E1',
                                            fontSize: '0.95rem'
                                        }}
                                    />
                                    <button
                                        type="submit"
                                        className="ot-btn primary"
                                        disabled={stkState === 'sending'}
                                        style={{ padding: '0.72rem 1.2rem' }}
                                    >
                                        {stkState === 'sending' ? 'Sending prompt...' : 'Send M-Pesa PIN Prompt'}
                                    </button>
                                </form>
                                {stkMessage && (
                                    <p style={{
                                        margin: '0.75rem 0 0',
                                        fontSize: '0.84rem',
                                        fontWeight: 600,
                                        color: stkState === 'error' ? '#DC2626' : '#047857'
                                    }}>
                                        {stkMessage}
                                    </p>
                                )}
                            </div>
                        </section>
                    )}

                    {/* 2. Unpaid Paybill Instructions Card (Only when Unpaid Paybill) */}
                    {isPaybillUnpaid && (
                        <section className="ot-card ot-paybill-action-card">
                            {isReported ? (
                                <div className="ot-reported-callout" style={{ padding: '1.2rem 1.4rem' }}>
                                    <div className="ot-paybill-icon-wrap" style={{ background: '#FEF3C7', color: '#B45309', borderRadius: '50%', padding: '0.6rem', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <FaClock size={20} />
                                    </div>
                                    <div style={{ flex: 1 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.25rem' }}>
                                            <h3 className="ot-card-title" style={{ margin: 0, fontSize: '1rem', color: '#92400E' }}>
                                                Payment Being Verified
                                            </h3>
                                            {order.paymentReporting?.mpesaCode && (
                                                <span style={{
                                                    background: '#FEF08A',
                                                    color: '#854D0E',
                                                    padding: '2px 8px',
                                                    borderRadius: '6px',
                                                    fontSize: '0.78rem',
                                                    fontWeight: 800,
                                                    fontFamily: 'monospace',
                                                    letterSpacing: '0.5px'
                                                }}>
                                                    Code: {order.paymentReporting.mpesaCode}
                                                </span>
                                            )}
                                        </div>
                                        <p style={{ margin: 0, fontSize: '0.84rem', color: '#78350F', lineHeight: 1.5 }}>
                                            Your payment is being verified. Your order is reserved.
                                        </p>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    {/* Rejected Code Alert Banner (Live via SSE or on load) */}
                                    {hasRejectedCode && (
                                        <div
                                            role="alert"
                                            style={{
                                                background: '#FEF2F2',
                                                border: '1px solid #FECACA',
                                                borderRadius: '12px',
                                                padding: '1rem 1.2rem',
                                                marginBottom: '1.25rem',
                                                color: '#991B1B'
                                            }}
                                        >
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.35rem' }}>
                                                <strong style={{ fontSize: '0.95rem', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                                                    <FaExclamationTriangle /> Action Required: M-Pesa Code Not Verified
                                                </strong>
                                                <span
                                                    style={{
                                                        background: '#FEE2E2',
                                                        color: '#991B1B',
                                                        border: '1px solid #FCA5A5',
                                                        padding: '2px 10px',
                                                        borderRadius: '999px',
                                                        fontSize: '0.76rem',
                                                        fontWeight: 800
                                                    }}
                                                >
                                                    {attemptsRemaining} {attemptsRemaining === 1 ? 'attempt' : 'attempts'} remaining
                                                </span>
                                            </div>
                                            <p style={{ margin: 0, fontSize: '0.84rem', color: '#7F1D1D', lineHeight: 1.5 }}>
                                                Code <strong style={{ fontFamily: 'monospace', letterSpacing: '0.5px' }}>{lastRejectedCode}</strong>:{' '}
                                                {lastRejectionReason || 'Could not be found on our DTB Paybill statement. Please check your M-Pesa SMS and enter the correct code below, or pay directly via M-Pesa Prompt.'}
                                            </p>
                                        </div>
                                    )}

                                    <div className="ot-paybill-action-header">
                                        <div className="ot-paybill-icon-wrap">
                                            <FaClock />
                                        </div>
                                        <div>
                                            <h3 className="ot-card-title">
                                                {hasRejectedCode ? 'Complete or Update Payment' : 'DTB Paybill Payment Instructions'}
                                            </h3>
                                            <p className="ot-card-subtitle">
                                                {hasRejectedCode
                                                    ? 'Enter the correct M-Pesa code below, or pay instantly with an M-Pesa PIN prompt on your phone.'
                                                    : 'Your beans are reserved! Complete payment to begin artisan batch roasting.'}
                                            </p>
                                        </div>
                                    </div>

                                    <div className="ot-paybill-specs-grid">
                                        <div className="ot-spec-box">
                                            <span className="ot-spec-label">Business No. (Paybill)</span>
                                            <strong className="ot-spec-val">{paybillNumber}</strong>
                                            <span className="ot-spec-sub">Diamond Trust Bank (DTB)</span>
                                        </div>

                                        <div className="ot-spec-box highlight">
                                            <span className="ot-spec-label">Account No.</span>
                                            <div className="ot-account-copy-row">
                                                <strong className="ot-spec-val">{paybillAccount}</strong>
                                                <button
                                                    type="button"
                                                    className="ot-copy-btn"
                                                    onClick={handleCopyAccount}
                                                    title="Copy DTB Account Number"
                                                >
                                                    {copiedAccount ? 'Copied!' : 'Copy'}
                                                </button>
                                            </div>
                                            <span className="ot-spec-sub">Rerendet Farm DTB</span>
                                        </div>

                                        <div className="ot-spec-box">
                                            <span className="ot-spec-label">Reference / Order No.</span>
                                            <div className="ot-account-copy-row">
                                                <strong className="ot-spec-val">{order.orderNumber}</strong>
                                                <button
                                                    type="button"
                                                    className="ot-copy-btn"
                                                    onClick={handleCopyOrderNumber}
                                                    title="Copy Order Number"
                                                >
                                                    {copiedOrderNum ? 'Copied!' : 'Copy'}
                                                </button>
                                            </div>
                                            <span className="ot-spec-sub notice">Enter in M-Pesa Remarks</span>
                                        </div>

                                        <div className="ot-spec-box">
                                            <span className="ot-spec-label">Amount Due</span>
                                            <strong className="ot-spec-val gold">
                                                KES {(order.outstandingBalance !== undefined ? order.outstandingBalance : order.total)?.toLocaleString()}
                                            </strong>
                                            <span className="ot-spec-sub">
                                                {isPartial ? 'Remaining Balance' : 'Full Order Total'}
                                            </span>
                                        </div>
                                    </div>

                                    {/* Option A: Payment Code Submission */}
                                    <div className="ot-report-panel">
                                        <div className="ot-report-trigger-row">
                                            <div>
                                                <strong className="ot-report-prompt">
                                                    {hasRejectedCode ? 'Option 1: Enter Correct M-Pesa Confirmation Code' : 'Already sent your M-Pesa payment?'}
                                                </strong>
                                                <p className="ot-report-help">
                                                    {hasRejectedCode
                                                        ? 'Check your M-Pesa confirmation SMS carefully and paste the 10-character transaction code.'
                                                        : 'Submit your M-Pesa transaction code to fast-track verification.'}
                                                </p>
                                            </div>
                                            {!hasRejectedCode && (
                                                <button
                                                    type="button"
                                                    className="ot-btn secondary sm"
                                                    onClick={() => setShowReportForm(prev => !prev)}
                                                >
                                                    {showReportForm ? 'Close Form' : "I've Made The Payment"}
                                                </button>
                                            )}
                                        </div>

                                        {(showReportForm || hasRejectedCode) && (
                                            <form onSubmit={handleReportPayment} className="ot-report-form">
                                                <div className="ot-input-field">
                                                    <label>M-Pesa Confirmation Code <span className="req">*</span></label>
                                                    <input
                                                        type="text"
                                                        placeholder="e.g. QKH7123456"
                                                        value={reportMpesaCode}
                                                        onChange={e => setReportMpesaCode(e.target.value.toUpperCase())}
                                                        required
                                                    />
                                                </div>
                                                <div className="ot-input-field">
                                                    <label>Phone or Notes (Optional)</label>
                                                    <input
                                                        type="text"
                                                        placeholder="e.g. Sent from 0712345678"
                                                        value={reportNotes}
                                                        onChange={e => setReportNotes(e.target.value)}
                                                    />
                                                </div>
                                                <button
                                                    type="submit"
                                                    disabled={submittingReport || attemptsRemaining <= 0}
                                                    className="ot-btn primary"
                                                >
                                                    {submittingReport
                                                        ? 'Submitting...'
                                                        : hasRejectedCode
                                                            ? 'Submit Corrected M-Pesa Code'
                                                            : 'Submit Payment Code for Verification'}
                                                </button>
                                            </form>
                                        )}
                                    </div>

                                    {/* Option B: Instant M-Pesa STK Push Prompt */}
                                    <div
                                        style={{
                                            marginTop: '1rem',
                                            padding: '1rem 1.15rem',
                                            borderRadius: '12px',
                                            background: '#F8FAFC',
                                            border: '1px solid #E2E8F0'
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', marginBottom: '0.35rem' }}>
                                            <FaMobileAlt style={{ color: '#15803D' }} />
                                            <strong style={{ fontSize: '0.9rem', color: '#0F172A' }}>
                                                {hasRejectedCode ? "Option 2: Haven't paid yet? Pay via Instant M-Pesa Prompt" : 'Prefer an Instant M-Pesa PIN Prompt instead?'}
                                            </strong>
                                        </div>
                                        <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: '#64748B' }}>
                                            Get an automatic M-Pesa prompt on your phone for{' '}
                                            <strong>KES {(order.outstandingBalance !== undefined ? order.outstandingBalance : order.total)?.toLocaleString()}</strong>{' '}
                                            — instant receipt, no manual code needed.
                                        </p>

                                        {stkState === 'waiting' ? (
                                            <div style={{ padding: '0.9rem 1.1rem', borderRadius: '10px', background: '#ECFDF5', border: '1px solid #A7F3D0', color: '#065F46', fontSize: '0.84rem' }}>
                                                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
                                                    <div style={{ flex: 1, minWidth: '220px' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}>
                                                            <FaSync className="om-spin" style={{ color: '#059669', fontSize: '12px' }} />
                                                            <strong style={{ color: '#065F46' }}>Prompt sent to {stkPhone || 'your phone'}!</strong>
                                                        </div>
                                                        <p style={{ margin: '0 0 6px', fontSize: '0.8rem', color: '#047857' }}>
                                                            Enter your M-Pesa PIN when prompted. This page will update automatically once verified.
                                                        </p>
                                                        <span style={{ fontSize: '0.75rem', color: '#6B7280', display: 'block' }}>
                                                            Didn't receive the prompt? Please pay via DTB Paybill <strong>{paybillNumber}</strong> (Account No: <strong>{paybillAccount}</strong> &bull; Ref: {order.orderNumber}) and enter the code in Option 1 above.
                                                        </span>
                                                    </div>
                                                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                        <button
                                                            type="button"
                                                            onClick={() => { setStkState('idle'); setStkMessage(''); }}
                                                            style={{ background: '#FFFFFF', border: '1px solid #CBD5E1', color: '#334155', borderRadius: '6px', padding: '5px 10px', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}
                                                        >
                                                            Enter Code Instead
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={handlePayViaStkPrompt}
                                                            style={{ background: '#059669', border: 'none', color: '#FFFFFF', borderRadius: '6px', padding: '5px 10px', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}
                                                        >
                                                            Resend Prompt
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                        ) : stkState === 'error' ? (
                                            <div style={{ padding: '0.85rem 1rem', borderRadius: '10px', background: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.84rem', marginBottom: '0.75rem' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                                                    <span>{stkMessage || 'Could not send M-Pesa prompt.'}</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => { setStkState('idle'); setStkMessage(''); }}
                                                        style={{ background: '#FFFFFF', border: '1px solid #FECACA', color: '#DC2626', borderRadius: '6px', padding: '4px 8px', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer' }}
                                                    >
                                                        Dismiss
                                                    </button>
                                                </div>
                                            </div>
                                        ) : null}

                                        {stkState !== 'waiting' && (
                                            <form onSubmit={handlePayViaStkPrompt} style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                                                <input
                                                    type="tel"
                                                    value={stkPhone}
                                                    onChange={e => setStkPhone(e.target.value)}
                                                    placeholder="Safaricom number e.g. 0712345678"
                                                    style={{
                                                        flex: '1 1 200px',
                                                        padding: '0.6rem 0.85rem',
                                                        borderRadius: '8px',
                                                        border: '1px solid #CBD5E1',
                                                        fontSize: '0.88rem',
                                                        background: '#FFFFFF',
                                                        color: '#0F172A'
                                                    }}
                                                />
                                                <button
                                                    type="submit"
                                                    disabled={stkState === 'sending'}
                                                    style={{
                                                        padding: '0.6rem 1.15rem',
                                                        borderRadius: '8px',
                                                        border: 'none',
                                                        background: '#18181B',
                                                        color: '#FFFFFF',
                                                        fontWeight: 700,
                                                        fontSize: '0.84rem',
                                                        cursor: stkState === 'sending' ? 'not-allowed' : 'pointer',
                                                        whiteSpace: 'nowrap'
                                                    }}
                                                >
                                                    {stkState === 'sending'
                                                        ? 'Sending Prompt...'
                                                        : `Send M-Pesa Prompt (KES ${(order.outstandingBalance !== undefined ? order.outstandingBalance : order.total)?.toLocaleString()})`}
                                                </button>
                                            </form>
                                        )}

                                        {stkState === 'error' && stkMessage && (
                                            <p style={{ margin: '0.5rem 0 0', fontSize: '0.8rem', color: '#DC2626', fontWeight: 600 }}>
                                                {stkMessage}
                                            </p>
                                        )}
                                    </div>
                                </>
                            )}
                        </section>
                    )}

                    {/* 3. Customer Delivery Confirmation Prompt */}
                    {!isCancelled && !isExpired && (order.fulfillmentStatus === 'shipped' || order.customerDeliveredConfirmed) && (
                        <section className="ot-card ot-delivery-confirm-card">
                            <div className="ot-confirm-content">
                                <div className="ot-confirm-icon-box">
                                    <FaCheckCircle />
                                </div>
                                <div>
                                    <h3 className="ot-card-title">
                                        {order.customerDeliveredConfirmed ? 'Package Arrival Confirmed' : 'Has Your Coffee Arrived?'}
                                    </h3>
                                    <p className="ot-card-subtitle">
                                        {order.customerDeliveredConfirmed
                                            ? 'Thank you for confirming receipt. Enjoy your fresh highland coffee!'
                                            : 'Let our team know when your parcel arrives so we can finalize delivery records.'}
                                    </p>
                                </div>
                            </div>

                            {!order.customerDeliveredConfirmed && (
                                <button
                                    type="button"
                                    onClick={handleConfirmDelivery}
                                    disabled={confirmingDelivery}
                                    className="ot-btn primary"
                                >
                                    <FaCheck /> {confirmingDelivery ? 'Confirming...' : 'I Have Received My Coffee'}
                                </button>
                            )}
                        </section>
                    )}

                    {/* 4. Live Logistical Checkpoints (If events exist) */}
                    {order.trackingHistory && order.trackingHistory.length > 0 && (
                        <section className="ot-card ot-checkpoints-card">
                            <div className="ot-card-header">
                                <div>
                                    <h3 className="ot-card-title">
                                        <FaHistory className="ot-title-icon" /> Live Delivery Checkpoints
                                    </h3>
                                    <p className="ot-card-subtitle">Official courier scans and roastery logs</p>
                                </div>
                                <button
                                    type="button"
                                    className="ot-refresh-round"
                                    onClick={() => fetchOrderDetails(false)}
                                    title="Refresh tracking data"
                                >
                                    <FaSync />
                                </button>
                            </div>

                            <div className="ot-checkpoints-timeline">
                                <AnimatePresence mode="popLayout">
                                    {order.trackingHistory.slice().reverse().map((event, idx) => (
                                        <motion.div
                                            key={idx}
                                            className="ot-checkpoint-entry"
                                            initial={{ opacity: 0, x: -10 }}
                                            animate={{ opacity: 1, x: 0 }}
                                            transition={{ delay: idx * 0.05 }}
                                        >
                                            <div className="ot-checkpoint-icon">
                                                {getStatusIcon(event.status)}
                                            </div>
                                            <div className="ot-checkpoint-body">
                                                <div className="ot-checkpoint-meta">
                                                    <span className="ot-checkpoint-status">{getStatusLabel(event.status)}</span>
                                                    <span className="ot-checkpoint-time">
                                                        {new Date(event.timestamp).toLocaleString([], {
                                                            month: 'short',
                                                            day: 'numeric',
                                                            hour: '2-digit',
                                                            minute: '2-digit'
                                                        })}
                                                    </span>
                                                </div>
                                                <p className="ot-checkpoint-msg">{event.message}</p>
                                                {event.location && (
                                                    <div className="ot-checkpoint-loc">
                                                        <FaMapMarkerAlt /> {event.location}
                                                    </div>
                                                )}
                                            </div>
                                        </motion.div>
                                    ))}
                                </AnimatePresence>
                            </div>
                        </section>
                    )}
                </div>

                {/* Right / Sidebar Column */}
                <div className="ot-col-sidebar">

                    {/* Order Summary & Items */}
                    <section className="ot-card ot-summary-box">
                        <div className="ot-card-header">
                            <h3 className="ot-card-title">Order Summary</h3>
                            <span className="ot-items-badge">
                                {order.items?.length || 0} {(order.items?.length === 1 ? 'item' : 'items')}
                            </span>
                        </div>

                        <div className="ot-items-stack">
                            {(order.items || []).map((item, idx) => (
                                <div key={idx} className="ot-item-cell">
                                    {item.image ? (
                                        <img
                                            src={item.image}
                                            alt={item.name}
                                            className="ot-item-thumb"
                                            onError={(e) => { e.currentTarget.style.display = 'none'; }}
                                        />
                                    ) : (
                                        <div className="ot-item-fallback"><FaCoffee /></div>
                                    )}
                                    <div className="ot-item-details">
                                        <div className="ot-item-name">{item.name}</div>
                                        <div className="ot-item-sub">
                                            {item.size || 'Standard'}{item.grind ? ` · ${item.grind}` : ''} · Qty: {item.quantity || 1}
                                        </div>
                                    </div>
                                    <div className="ot-item-price">
                                        KES {((item.price || item.unitPrice || 0) * (item.quantity || 1)).toLocaleString()}
                                    </div>
                                </div>
                            ))}
                        </div>

                        {/* Price Breakdown */}
                        <div className="ot-pricing-breakdown">
                            <div className="ot-pricing-row">
                                <span>Highland Delivery</span>
                                <span>{order.shippingCost > 0 ? `KES ${order.shippingCost.toLocaleString()}` : 'Free'}</span>
                            </div>
                            {order.discountAmount > 0 && (
                                <div className="ot-pricing-row discount">
                                    <span>Special Discount</span>
                                    <span>− KES {order.discountAmount.toLocaleString()}</span>
                                </div>
                            )}
                            <div className="ot-pricing-row grand">
                                <span>Total Amount</span>
                                <strong className="ot-grand-total">KES {order.total?.toLocaleString()}</strong>
                            </div>
                        </div>

                        {/* Payment Method & Receipt Status */}
                        <div className="ot-payment-status-strip">
                            <div className="ot-payment-method-tag">
                                <span className="ot-pay-label">Payment Method:</span>
                                <strong>
                                    {order.paymentMethod === 'cod' ? 'Cash on Delivery' : isPaybill ? 'DTB Paybill (516600)' : 'M-Pesa STK Push'}
                                </strong>
                            </div>
                            {isPaid && (
                                <div className="ot-receipt-tag">
                                    <FaReceipt /> Receipt #{cleanReceiptNo}
                                </div>
                            )}
                        </div>

                        {/* Actions */}
                        <div className="ot-summary-actions">
                            {(isPaid || order.receipt?.receiptNumber) && (
                                <a
                                    href={receiptUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="ot-btn primary receipt-btn"
                                >
                                    <FaFileAlt /> Download Official Receipt (PDF)
                                </a>
                            )}
                            <Link to="/#coffee-shop" className="ot-btn secondary shop-btn">
                                Browse Coffee Shop
                            </Link>
                        </div>
                    </section>

                    {/* Delivery Destination Card */}
                    <section className="ot-card ot-delivery-box">
                        <div className="ot-card-header">
                            <h3 className="ot-card-title">Delivery Destination</h3>
                            <FaMapMarkerAlt className="ot-title-icon" />
                        </div>
                        <div className="ot-delivery-content">
                            <strong className="ot-recipient-name">{customerFullName}</strong>
                            {(order.shippingAddress?.phone || order.contact?.phone) && (
                                <div className="ot-delivery-row">
                                    <FaPhoneAlt className="ot-sub-icon" />
                                    <span>{order.shippingAddress?.phone || order.contact?.phone}</span>
                                </div>
                            )}
                            <div className="ot-delivery-row">
                                <FaMapMarkerAlt className="ot-sub-icon" />
                                <span>
                                    {order.shippingAddress?.address ? `${order.shippingAddress.address}, ` : ''}
                                    {deliveryTown}, {deliveryCounty}
                                </span>
                            </div>
                        </div>
                    </section>

                    {/* WhatsApp Support Card */}
                    <section className="ot-card ot-concierge-box">
                        <div className="ot-concierge-icon">
                            <FaWhatsapp />
                        </div>
                        <div>
                            <h4 className="ot-concierge-title">Need Help with Your Order?</h4>
                            <p className="ot-concierge-sub">
                                Questions about your order, grind, or delivery?
                            </p>
                        </div>
                        <a
                            href={`https://wa.me/${whatsappNumber}?text=${encodeURIComponent(
                                `Hello Rerendet Coffee, I'm checking in on Order #${order.orderNumber} (KES ${order.total?.toLocaleString()}) for ${customerFirstName}.`
                            )}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ot-btn whatsapp"
                        >
                            <FaWhatsapp /> Chat on WhatsApp
                        </a>
                    </section>
                </div>
            </div>
        </div>
    );
};

export default OrderTracking;
