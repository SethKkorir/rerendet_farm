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
    const [status, setStatus] = useState('processing'); // 'processing' | 'success' | 'failed' | 'retrying'
    const [failureDetails, setFailureDetails] = useState(null);
    const [transactionId, setTransactionId] = useState('');
    const [activePhone, setActivePhone] = useState(phone || '');
    const [showPhoneEditor, setShowPhoneEditor] = useState(false);
    const [tempPhone, setTempPhone] = useState(phone || '');
    const pollIntervalRef = useRef(null);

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
            return;
        }

        const phoneToUse = activePhone || phone;

        if (paymentMethod === 'mpesa') {
            if (orderId && phoneToUse && phoneToUse !== '0700000000') {
                triggerRealMpesaPayment(phoneToUse);
            } else {
                simulateMpesaPayment(phoneToUse);
            }
        } else if (paymentMethod === 'card') {
            simulateCardPayment();
        }

        return () => clearActiveInterval();
    }, [isOpen, paymentMethod, orderId]);

    const triggerRealMpesaPayment = async (phoneToUse = activePhone) => {
        clearActiveInterval();
        setStatus('processing');
        setFailureDetails(null);
        setShowPhoneEditor(false);

        try {
            const response = await fetch('/api/payments/mpesa/stk', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({ orderId, phoneNumber: phoneToUse })
            });

            const result = await response.json();

            if (response.status === 202 && result.retrying) {
                setStatus('retrying');
                return;
            }

            if (!result.success) {
                throw new Error(result.message || 'Payment initiation failed');
            }

            setTransactionId(result.checkoutRequestId || '');
            pollPaymentStatus(result.checkoutRequestId);

        } catch (error) {
            const details = getFailureDetails(null, error.message, amount);
            setStatus('failed');
            setFailureDetails(details);
        }
    };

    const pollPaymentStatus = (checkoutRequestId) => {
        clearActiveInterval();
        let attempts = 0;
        const maxAttempts = 24; // 72s total

        pollIntervalRef.current = setInterval(async () => {
            attempts++;
            if (attempts > maxAttempts) {
                clearActiveInterval();
                setStatus('failed');
                setFailureDetails(getFailureDetails('1037', 'Prompt timed out', amount));
                return;
            }

            try {
                const response = await fetch(`/api/payments/mpesa/status/${checkoutRequestId}`, {
                    headers: { 'Authorization': `Bearer ${token}` }
                });

                const result = await response.json();
                if (result.success) {
                    if (result.status === 'SUCCESS') {
                        clearActiveInterval();
                        setStatus('success');
                        setTimeout(() => {
                            onSuccess?.({ transactionId: checkoutRequestId, method: 'mpesa' });
                        }, 1000);
                    } else if (result.status === 'FAILED') {
                        clearActiveInterval();
                        setStatus('failed');
                        setFailureDetails(getFailureDetails(result.resultCode, result.message, amount));
                    }
                }
            } catch (err) {
                console.error('Polling error:', err);
            }
        }, 3000);
    };

    const simulateMpesaPayment = async (phoneToUse = activePhone) => {
        clearActiveInterval();
        setStatus('processing');
        setFailureDetails(null);
        setShowPhoneEditor(false);

        await new Promise(resolve => setTimeout(resolve, 2200));

        const isSuccess = Math.random() > 0.15;

        if (isSuccess) {
            const txId = `WS_CO_${Date.now()}`;
            try {
                if (orderNumber) {
                    await fetch('/api/payments/mpesa/callback', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            orderNumber,
                            amount,
                            transactionId: txId,
                            status: 'Success'
                        })
                    });
                }
            } catch (_) {}
            setTransactionId(txId);
            setStatus('success');
            setTimeout(() => {
                onSuccess?.({ transactionId: txId, method: 'mpesa' });
            }, 1000);
        } else {
            const mockFailures = [
                { code: '1', desc: 'Insufficient funds' },
                { code: '2001', desc: 'Wrong PIN' },
                { code: '1032', desc: 'Cancelled by user' },
                { code: '1037', desc: 'Prompt timed out' }
            ];
            const chosen = mockFailures[Math.floor(Math.random() * mockFailures.length)];
            setStatus('failed');
            setFailureDetails(getFailureDetails(chosen.code, chosen.desc, amount));
        }
    };

    const simulateCardPayment = async () => {
        clearActiveInterval();
        setStatus('processing');
        setFailureDetails(null);

        await new Promise(resolve => setTimeout(resolve, 2000));

        const isSuccess = Math.random() > 0.1;
        if (isSuccess) {
            let txId = `CRD_${Date.now()}`;
            try {
                if (orderId) {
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
                    if (payData?.data?.transactionId) txId = payData.data.transactionId;
                }
            } catch (_) {}
            setTransactionId(txId);
            setStatus('success');
            setTimeout(() => {
                onSuccess?.({ transactionId: txId, method: 'card' });
            }, 1000);
        } else {
            setStatus('failed');
            setFailureDetails({
                title: 'Card Declined',
                message: 'Your card was declined by the bank. Please try another method.'
            });
        }
    };

    const handleRetry = () => {
        const targetPhone = activePhone || phone;
        if (paymentMethod === 'mpesa') {
            if (orderId && targetPhone && targetPhone !== '0700000000') {
                triggerRealMpesaPayment(targetPhone);
            } else {
                simulateMpesaPayment(targetPhone);
            }
        } else {
            simulateCardPayment();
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
                        {status === 'processing' && (
                            <button
                                type="button"
                                className="ppm-btn-ghost"
                                onClick={handleDifferentMethod}
                            >
                                Cancel Prompt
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
