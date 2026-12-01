// components/PaymentProcessingModal/PaymentProcessingModal.jsx
import React, { useEffect, useState, useContext, useRef } from 'react';
import { AppContext } from '../../context/AppContext';
import {
    FaCheckCircle,
    FaTimesCircle,
    FaCreditCard,
    FaRedo,
    FaMobileAlt
} from 'react-icons/fa';
import './PaymentProcessingModal.css';

/**
 * Concise, clean categorization of M-Pesa outcomes
 */
const getFailureDetails = (resultCode, rawMessage = '', amount = 0) => {
    const code = String(resultCode ?? '').trim();
    const desc = String(rawMessage ?? '').toLowerCase();
    const formattedAmount = Number(amount || 0).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });

    if (code === '1' || desc.includes('insufficient') || desc.includes('balance')) {
        return {
            title: 'Insufficient Balance',
            message: `Your M-Pesa balance is less than KSh ${formattedAmount}. Please top up and retry.`
        };
    }

    if (code === '2001' || desc.includes('pin') || desc.includes('authentication')) {
        return {
            title: 'Incorrect PIN',
            message: 'Wrong PIN entered on your phone. Tap retry to get a fresh prompt.'
        };
    }

    if (code === '1032' || desc.includes('cancel') || desc.includes('dismiss') || desc.includes('declined')) {
        return {
            title: 'Prompt Cancelled',
            message: 'Payment was cancelled on your phone.'
        };
    }

    if (code === '1037' || desc.includes('timeout') || desc.includes('timed out') || desc.includes('unreachable')) {
        return {
            title: 'Prompt Timed Out',
            message: 'Keep your phone unlocked and tap retry.'
        };
    }

    return {
        title: 'Payment Failed',
        message: rawMessage || 'Could not complete payment. Please retry.'
    };
};

const PaymentProcessingModal = ({
    isOpen,
    paymentMethod,
    amount,
    phone,
    orderId,
    orderNumber,
    onSuccess,
    onFailure,
    onCancel
}) => {
    const { token, publicSettings } = useContext(AppContext);
    const [status, setStatus] = useState('processing');
    const [failureDetails, setFailureDetails] = useState(null);
    const [transactionId, setTransactionId] = useState('');
    const [activePhone, setActivePhone] = useState(phone || '');
    const [showPhoneEditor, setShowPhoneEditor] = useState(false);
    const [tempPhone, setTempPhone] = useState(phone || '');
    const pollIntervalRef = useRef(null);
    const requestIdempotencyKeyRef = useRef(null);
    const activeAttemptIdRef = useRef(null);
    const startedRef = useRef(false);
    const completionNotifiedRef = useRef(false);

    useEffect(() => {
        if (phone) {
            setActivePhone(phone);
            setTempPhone(phone);
        }
    }, [phone]);

    const clearActiveInterval = () => {
        if (pollIntervalRef.current) {
            clearInterval(pollIntervalRef.current);
            pollIntervalRef.current = null;
        }
    };

    useEffect(() => {
        if (!isOpen) {
            clearActiveInterval();
            setStatus('processing');
            setFailureDetails(null);
            setTransactionId('');
            setShowPhoneEditor(false);
            startedRef.current = false;
            completionNotifiedRef.current = false;
            return;
        }

        if (startedRef.current) return;
        startedRef.current = true;

        if (paymentMethod === 'mpesa') {
            const phoneToUse = activePhone || phone;
            if (!orderId || !phoneToUse) {
                setStatus('failed');
                setFailureDetails({
                    title: 'Payment Details Required',
                    message: 'A valid order and M-Pesa phone number are required to start payment.'
                });
            } else {
                triggerRealMpesaPayment(phoneToUse);
            }
        } else if (paymentMethod === 'card') {
            simulateCardPayment();
        }

        return () => clearActiveInterval();
    }, [isOpen, paymentMethod, orderId]);

    const handleAttemptStatus = (result) => {
        const statusValue = String(result?.status || result?.data?.status || '').toUpperCase();
        const attemptId = result?.paymentId || result?.data?.paymentId;
        const receiptNumber = result?.receiptNumber || result?.data?.receiptNumber;

        if (attemptId) activeAttemptIdRef.current = attemptId;
        if (result?.checkoutRequestId || result?.data?.checkoutRequestId) {
            setTransactionId(result.checkoutRequestId || result.data.checkoutRequestId);
        } else if (attemptId) {
            setTransactionId(attemptId);
        }

        if (statusValue === 'SUCCESS') {
            clearActiveInterval();
            setStatus('success');
            if (!completionNotifiedRef.current) {
                completionNotifiedRef.current = true;
                setTimeout(() => {
                    onSuccess?.({
                        transactionId: receiptNumber || transactionId || attemptId,
                        receiptNumber,
                        method: 'mpesa'
                    });
                }, 800);
            }
        } else if (statusValue === 'FAILED' || statusValue === 'CANCELLED') {
            clearActiveInterval();
            setStatus('failed');
            setFailureDetails(getFailureDetails(
                result?.resultCode || result?.data?.resultCode,
                result?.message || result?.data?.message || 'M-Pesa did not complete the payment.',
                amount
            ));
        } else if (statusValue === 'RECONCILIATION_REQUIRED' || statusValue === 'UNKNOWN') {
            clearActiveInterval();
            setStatus('review');
            setFailureDetails({
                title: 'Payment Status Needs Checking',
                message: result?.reconciliationNote || result?.data?.reconciliationNote ||
                    'We could not confirm the payment yet. Do not retry; your order is being checked.'
            });
        } else if (statusValue) {
            setStatus('processing');
        }
    };

    const triggerRealMpesaPayment = async (phoneToUse = activePhone) => {
        clearActiveInterval();
        setStatus('processing');
        setFailureDetails(null);
        setShowPhoneEditor(false);
        if (!requestIdempotencyKeyRef.current) {
            requestIdempotencyKeyRef.current = globalThis.crypto?.randomUUID
                ? globalThis.crypto.randomUUID()
                : `mpesa-${Date.now()}-${Math.random().toString(36).slice(2)}`;
        }

        try {
            const response = await fetch('/api/payments/mpesa/stk', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`,
                    'Idempotency-Key': requestIdempotencyKeyRef.current
                },
                body: JSON.stringify({ orderId, phoneNumber: phoneToUse })
            });

            const result = await response.json();
            if (result.paymentId || result.data?.paymentId) {
                activeAttemptIdRef.current = result.paymentId || result.data.paymentId;
            }
            if (!response.ok && !result.status) {
                setStatus('failed');
                setFailureDetails(getFailureDetails(null, result.message || 'Payment initiation failed.', amount));
                return;
            }
            handleAttemptStatus(result);
            if (!['SUCCESS', 'FAILED', 'CANCELLED', 'RECONCILIATION_REQUIRED'].includes(
                String(result.status || result.data?.status || '').toUpperCase()
            )) {
                const paymentId = result.paymentId || result.data?.paymentId;
                if (paymentId) pollPaymentStatus(paymentId);
            }
        } catch (error) {
            try {
                const statusResponse = await fetch(
                    `/api/payments/mpesa/attempt/${encodeURIComponent(requestIdempotencyKeyRef.current)}`,
                    { headers: { 'Authorization': `Bearer ${token}` } }
                );
                const statusResult = await statusResponse.json();
                if (statusResponse.ok && statusResult.success) {
                    handleAttemptStatus(statusResult);
                    if (!['SUCCESS', 'FAILED', 'CANCELLED', 'RECONCILIATION_REQUIRED'].includes(
                        String(statusResult.status || '').toUpperCase()
                    ) && statusResult.paymentId) {
                        pollPaymentStatus(statusResult.paymentId);
                    }
                    return;
                }
            } catch (statusError) {
                console.error('Unable to recover M-Pesa request status:', statusError);
            }
            setStatus('review');
            setFailureDetails({
                title: 'Payment Status Needs Checking',
                message: 'The request could not be confirmed. Do not retry until the order status is checked.'
            });
        }
    };

    const pollPaymentStatus = (paymentId) => {
        clearActiveInterval();
        let attempts = 0;
        const maxAttempts = 18;

        pollIntervalRef.current = setInterval(async () => {
            attempts++;
            if (attempts > maxAttempts) {
                clearActiveInterval();
                setStatus('pending');
                return;
            }

            try {
                const response = await fetch(`/api/payments/${paymentId}/status`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });

                const result = await response.json();
                if (response.ok && result.success) {
                    handleAttemptStatus(result);
                    if (['SUCCESS', 'FAILED', 'CANCELLED', 'RECONCILIATION_REQUIRED', 'UNKNOWN'].includes(
                        String(result.status || '').toUpperCase()
                    )) {
                        clearActiveInterval();
                    }
                }
            } catch (pollError) {
                console.error('M-Pesa status polling error:', pollError);
            }
        }, 5000);
    };

    const simulateCardPayment = async () => {
        clearActiveInterval();
        setStatus('processing');
        setFailureDetails(null);

        try {
            const payRes = await fetch('/api/payments/card', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    orderId,
                    cardDetails: { brand: 'visa', cardNumber: '4242' }
                })
            });
            const payData = await payRes.json();
            if (!payRes.ok || !payData.success || !payData.data?.transactionId) {
                throw new Error(payData.message || 'Card payment could not be completed.');
            }

            const txId = payData.data.transactionId;
            setTransactionId(txId);
            setStatus('success');
            setTimeout(() => {
                onSuccess?.({ transactionId: txId, method: 'card' });
            }, 1000);
        } catch (error) {
            setStatus('failed');
            setFailureDetails({
                title: 'Card Payment Unavailable',
                message: error.message || 'Card payment could not be completed. Please choose another method.'
            });
        }
    };

    const handleRetry = () => {
        const targetPhone = activePhone || phone;
        if (paymentMethod === 'mpesa') {
            if (orderId && targetPhone) {
                requestIdempotencyKeyRef.current = null;
                activeAttemptIdRef.current = null;
                completionNotifiedRef.current = false;
                triggerRealMpesaPayment(targetPhone);
            } else {
                setStatus('failed');
                setFailureDetails({
                    title: 'Payment Details Required',
                    message: 'A valid order and M-Pesa phone number are required to retry.'
                });
            }
        } else {
            simulateCardPayment();
        }
    };

    const handleCheckStatus = async () => {
        const key = requestIdempotencyKeyRef.current;
        const paymentId = activeAttemptIdRef.current;
        const endpoint = paymentId
            ? `/api/payments/${paymentId}/status`
            : key
                ? `/api/payments/mpesa/attempt/${encodeURIComponent(key)}`
                : null;

        if (!endpoint) return;
        clearActiveInterval();
        setStatus('processing');
        try {
            const response = await fetch(endpoint, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(result.message || 'Could not retrieve payment status.');
            }
            handleAttemptStatus(result);
            if (!['SUCCESS', 'FAILED', 'CANCELLED', 'RECONCILIATION_REQUIRED', 'UNKNOWN'].includes(
                String(result.status || '').toUpperCase()
            )) {
                pollPaymentStatus(result.paymentId || paymentId);
            }
        } catch (error) {
            setStatus('pending');
            setFailureDetails({
                title: 'Payment Is Still Being Checked',
                message: error.message || 'Please check the order again shortly.'
            });
        }
    };

    const handleDifferentMethod = () => {
        clearActiveInterval();
        if (onCancel) onCancel();
        else if (onFailure) onFailure();
    };

    const handleSaveNewPhone = (e) => {
        e?.preventDefault();
        const clean = tempPhone.trim().replace(/[^0-9+]/g, '');
        if (clean.length >= 9) {
            setActivePhone(clean);
            setShowPhoneEditor(false);
        }
    };

    if (!isOpen) return null;

    return (
        <div className="payment-modal-overlay">
            <div className={`payment-modal modern-theme ${status}`}>
                {/* Glow accent */}
                <div className={`modal-glow-bar ${status}`} />

                <div className="payment-modal-content">
                    {/* Method Tag */}
                    <div className={`ppm-method-tag ${paymentMethod}`}>
                        {paymentMethod === 'mpesa' ? (
                            <>
                                <FaMobileAlt className="ppm-method-icon" />
                                <span>Lipa na M-Pesa</span>
                                {publicSettings?.payment?.tillNumber && (
                                    <span style={{ opacity: 0.85 }}>• Till {publicSettings.payment.tillNumber}</span>
                                )}
                            </>
                        ) : (
                            <>
                                <FaCreditCard className="ppm-method-icon" />
                                <span>Card Gateway</span>
                            </>
                        )}
                    </div>

                    {/* Visual Orb */}
                    <div className={`ppm-orb-container ${status}`}>
                        {status === 'processing' && (
                            <div className="ppm-spinner-assembly">
                                <div className="ppm-spinner-outer" />
                                <div className="ppm-spinner-core">
                                    {paymentMethod === 'mpesa' ? <FaMobileAlt className="ppm-center-icon" /> : <FaCreditCard className="ppm-center-icon" />}
                                </div>
                            </div>
                        )}
                        {status === 'retrying' && (
                            <div className="ppm-retrying-ring">
                                <FaRedo className="ppm-spin-icon" />
                            </div>
                        )}
                        {status === 'success' && (
                            <div className="ppm-success-badge">
                                <FaCheckCircle />
                            </div>
                        )}
                        {status === 'failed' && (
                            <div className="ppm-failed-badge">
                                <FaTimesCircle />
                            </div>
                        )}
                    </div>

                    {/* Amount */}
                    <div className="ppm-amount-container">
                        <span className="ppm-curr-label">KSh</span>
                        <span className="ppm-curr-val">
                            {(amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                    </div>

                    {/* 1. PROCESSING STATE: Clean & Direct */}
                    {status === 'processing' && (
                        <div className="ppm-clean-box">
                            <p className="ppm-box-title">Enter your M-Pesa PIN</p>
                            <p className="ppm-box-sub">
                                Prompt sent to <strong>{activePhone}</strong>. Keep phone unlocked.
                            </p>
                        </div>
                    )}

                    {(status === 'pending' || status === 'review') && (
                        <div className="ppm-clean-box">
                            <p className="ppm-box-title">
                                {failureDetails?.title || 'Payment is still processing'}
                            </p>
                            <p className="ppm-box-sub">
                                {failureDetails?.message || 'We are waiting for M-Pesa confirmation. Do not send another payment.'}
                            </p>
                        </div>
                    )}

                    {/* 2. SUCCESS STATE */}
                    {status === 'success' && (
                        <div className="ppm-clean-box">
                            <p className="ppm-box-title" style={{ color: '#166534' }}>Payment Confirmed!</p>
                            <p className="ppm-box-sub">Preparing your highland coffee order. Asante.</p>
                        </div>
                    )}

                    {/* 3. FAILED STATE: Few words, zero repetition */}
                    {status === 'failed' && (
                        <div className="ppm-clean-fail-box">
                            <h4 className="ppm-fail-title">{failureDetails?.title || 'Payment Failed'}</h4>
                            <p className="ppm-fail-desc">{failureDetails?.message || 'Could not complete payment.'}</p>

                            {paymentMethod === 'mpesa' && (
                                <div className="ppm-fail-phone-line">
                                    {!showPhoneEditor ? (
                                        <>
                                            <span>Sent to: <strong>{activePhone}</strong></span>
                                            <button
                                                type="button"
                                                className="ppm-link-btn"
                                                onClick={() => {
                                                    setTempPhone(activePhone);
                                                    setShowPhoneEditor(true);
                                                }}
                                            >
                                                Change
                                            </button>
                                        </>
                                    ) : (
                                        <form className="ppm-mini-phone-form" onSubmit={handleSaveNewPhone}>
                                            <input
                                                type="tel"
                                                value={tempPhone}
                                                onChange={(e) => setTempPhone(e.target.value)}
                                                placeholder="07XXXXXXXX"
                                                autoFocus
                                            />
                                            <button type="submit" className="ppm-mini-btn save">Save</button>
                                            <button type="button" className="ppm-mini-btn cancel" onClick={() => setShowPhoneEditor(false)}>✕</button>
                                        </form>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Action Buttons */}
                    <div className="ppm-button-group">
                        {(status === 'processing' || status === 'pending' || status === 'review') && (
                            <button
                                type="button"
                                className="ppm-btn-ghost"
                                onClick={handleDifferentMethod}
                            >
                                Close
                            </button>
                        )}

                        {(status === 'pending' || status === 'review') && (
                            <button
                                type="button"
                                className="ppm-btn-primary"
                                onClick={handleCheckStatus}
                            >
                                <FaRedo className="ppm-btn-icon" />
                                Check Status
                            </button>
                        )}

                        {status === 'failed' && (
                            <div className="ppm-failed-actions-grid">
                                <button
                                    type="button"
                                    className="ppm-btn-primary"
                                    onClick={handleRetry}
                                >
                                    <FaRedo className="ppm-btn-icon" />
                                    Retry STK Push
                                </button>
                                <button
                                    type="button"
                                    className="ppm-btn-secondary"
                                    onClick={handleDifferentMethod}
                                >
                                    Change Method
                                </button>
                            </div>
                        )}
                    </div>

                    {/* Discreet transaction ref at the very bottom only */}
                    {transactionId && (
                        <span className="ppm-subtle-ref">Ref: {transactionId}</span>
                    )}
                </div>
            </div>
        </div>
    );
};

export default PaymentProcessingModal;
