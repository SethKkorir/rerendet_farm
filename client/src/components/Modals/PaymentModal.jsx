// src/components/Modals/PaymentModal.jsx
import React, { useContext } from 'react';
import { AppContext } from '../../context/AppContext';
import { FaTimes, FaMobileAlt, FaCreditCard } from 'react-icons/fa';
import { useNavigate } from 'react-router-dom';
import './PaymentModal.css';

export const MpesaModal = () => {
  const { isMpesaModalOpen, setIsMpesaModalOpen, cartTotal, showNotification } = useContext(AppContext);
  const navigate = useNavigate();

  if (!isMpesaModalOpen) return null;

  return (
    <div className="modal active">
      <div className="modal-content">
        <div className="modal-header">
          <h2><FaMobileAlt /> M-Pesa Payment</h2>
          <button className="close-modal" onClick={() => setIsMpesaModalOpen(false)}>
            <FaTimes />
          </button>
        </div>
        <div className="modal-body">
          <p className="modal-info">
            Place your order through checkout to create a secure M-Pesa payment request. We will only confirm payment after Safaricom verifies it.
          </p>
          <div className="total-amount">
            <span>Cart total:</span>
            <span>KSh {cartTotal.toLocaleString()}</span>
          </div>
          <button
            type="button"
            className="btn primary btn-block"
            onClick={() => {
              setIsMpesaModalOpen(false);
              showNotification('Continue through checkout to pay with M-Pesa.', 'info');
              navigate('/checkout');
            }}
          >
            Continue to Checkout
          </button>
        </div>
      </div>
    </div>
  );
};

export const CardModal = () => {
  const { isCardModalOpen, setIsCardModalOpen, cartTotal, showNotification } = useContext(AppContext);
  const navigate = useNavigate();

  if (!isCardModalOpen) return null;

  return (
    <div className="modal active">
      <div className="modal-content">
        <div className="modal-header">
          <h2><FaCreditCard /> Card Payment</h2>
          <button className="close-modal" onClick={() => setIsCardModalOpen(false)}>
            <FaTimes />
          </button>
        </div>
        <div className="modal-body">
          <p className="modal-info">
            Card payments are not available in this quick-pay dialog. Continue through checkout to see the currently supported secure payment methods.
          </p>
            <div className="total-amount">
              <span>Total Amount:</span>
              <span>KSh {cartTotal.toLocaleString()}</span>
            </div>
            <button
              type="button"
              className="btn primary btn-block"
              onClick={() => {
                setIsCardModalOpen(false);
                showNotification('Choose a supported payment method at checkout.', 'info');
                navigate('/checkout');
              }}
            >
              Continue to Checkout
            </button>
        </div>
      </div>
    </div>
  );
};

const PaymentModals = (props) => (
  <>
    <MpesaModal {...props} />
    <CardModal {...props} />
  </>
);

export default PaymentModals;
