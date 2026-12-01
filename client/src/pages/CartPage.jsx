import React, { useContext, useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AppContext } from '../context/AppContext';
import { FaArrowLeft, FaArrowRight, FaMinus, FaPlus, FaShoppingBag, FaTrash } from 'react-icons/fa';
import { isProductOutOfStock } from '../utils/stockValidator';
import { trackFunnelEvent } from '../utils/funnelTracker';
import '../components/Checkout/Checkout.css';

const CartPage = () => {
  const {
    cart = [],
    savedForLater = [],
    removeFromCart,
    updateCartQuantity,
    saveForLater,
    moveToCart,
    removeSavedItem,
    publicSettings
  } = useContext(AppContext);
  const navigate = useNavigate();

  useEffect(() => {
    trackFunnelEvent('cart_viewed');
  }, []);

  const currencySymbol = publicSettings?.payment?.currencySymbol || 'KES';

  const itemsTotal = useMemo(() => (
    cart.reduce((sum, item) => sum + ((Number(item.price) || 0) * (Number(item.quantity) || 1)), 0)
  ), [cart]);

  return (
    <main className="checkout-page">
      <div className="checkout-container" style={{ maxWidth: '920px' }}>
        <div style={{ marginBottom: '1.5rem' }}>
          <Link
            to="/"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.5rem',
              color: 'var(--chk-text-muted)',
              textDecoration: 'none',
              fontWeight: 600,
              minHeight: '44px'
            }}
          >
            <FaArrowLeft /> Continue shopping
          </Link>
          <h1 style={{ margin: '0.25rem 0 0', fontSize: '1.85rem', fontWeight: 800 }}>Your Cart</h1>
        </div>

        {cart.length === 0 ? (
          <div className="chk-card-panel" style={{ textAlign: 'center', padding: '3rem 1.5rem' }}>
            <FaShoppingBag size={36} style={{ opacity: 0.45, marginBottom: '0.75rem' }} />
            <h2 style={{ margin: '0 0 0.5rem', fontSize: '1.25rem' }}>Your cart is empty</h2>
            <p style={{ color: 'var(--chk-text-muted)', marginBottom: '1.5rem' }}>
              Explore our single-origin highland Arabica roasts to get started.
            </p>
            <Link
              to="/"
              className="chk-gold-pay-btn"
              style={{ display: 'inline-flex', width: 'auto', padding: '0 1.75rem', textDecoration: 'none' }}
            >
              Browse Coffee
            </Link>
          </div>
        ) : (
          <div className="chk-single-grid">
            <div className="chk-card-panel">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {cart.map((item, idx) => {
                  const isOos = isProductOutOfStock(item);
                  const qty = Number(item.quantity) || 1;
                  const unitPrice = Number(item.price) || 0;
                  const lineTotal = unitPrice * qty;
                  const id = item.productId || item._id || item.id;

                  return (
                    <div
                      key={`${id}-${item.size || 'std'}-${item.grind || idx}`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '1rem',
                        paddingBottom: '1rem',
                        borderBottom: '1px solid var(--chk-border)'
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '1rem' }}>{item.name}</div>
                        <div style={{ fontSize: '0.84rem', color: 'var(--chk-text-muted)', marginTop: '0.2rem' }}>
                          {item.size || '250g'}{item.grind ? ` • ${item.grind}` : ''} • {currencySymbol} {unitPrice.toLocaleString()} each
                        </div>
                        <button
                          type="button"
                          onClick={() => saveForLater(id, item.size, item.grind)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            padding: 0,
                            marginTop: '0.35rem',
                            color: '#D4AF37',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            textDecoration: 'underline',
                            cursor: 'pointer'
                          }}
                        >
                          Save for later
                        </button>
                        {isOos && (
                          <span style={{ color: '#ef4444', fontSize: '0.78rem', fontWeight: 700 }}>
                            Out of stock
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', border: '1px solid var(--chk-border)', borderRadius: '8px' }}>
                          <button
                            type="button"
                            onClick={() => updateCartQuantity(id, qty - 1, item.size, item.grind)}
                            aria-label={`Decrease quantity of ${item.name}`}
                            style={{ minWidth: '44px', minHeight: '44px', background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
                          >
                            <FaMinus size={11} />
                          </button>
                          <span style={{ minWidth: '28px', textAlign: 'center', fontWeight: 700 }}>{qty}</span>
                          <button
                            type="button"
                            onClick={() => updateCartQuantity(id, qty + 1, item.size, item.grind)}
                            disabled={isOos}
                            aria-label={`Increase quantity of ${item.name}`}
                            style={{ minWidth: '44px', minHeight: '44px', background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
                          >
                            <FaPlus size={11} />
                          </button>
                        </div>

                        <div style={{ minWidth: '92px', textAlign: 'right', fontWeight: 800 }}>
                          {currencySymbol} {lineTotal.toLocaleString()}
                        </div>

                        <button
                          type="button"
                          onClick={() => removeFromCart(id, item.size, item.grind)}
                          aria-label={`Remove ${item.name} from cart`}
                          style={{ minWidth: '44px', minHeight: '44px', background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer' }}
                        >
                          <FaTrash size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <aside className="chk-card-panel">
              <h2 style={{ margin: '0 0 1rem', fontSize: '1.15rem', fontWeight: 800 }}>Order Summary</h2>
              <div className="chk-summary-line">
                <span>Items total</span>
                <strong>{currencySymbol} {itemsTotal.toLocaleString()}</strong>
              </div>
              <div className="chk-summary-line">
                <span>Delivery</span>
                <span style={{ color: 'var(--chk-text-muted)' }}>Calculated at checkout</span>
              </div>

              <div className="chk-mpesa-badges-box" style={{ marginTop: '1rem', marginBottom: '0.75rem' }} aria-label="Accepted payment methods">
                <span className="chk-mpesa-badge stk">M-PESA STK</span>
                <span className="chk-mpesa-badge paybill">DTB PAYBILL 516600</span>
              </div>

              <div style={{ fontSize: '0.74rem', color: 'var(--chk-text-muted)', textAlign: 'center', marginBottom: '0.85rem', lineHeight: '1.4' }}>
                ✉️ Official tax receipts and courier tracking IDs are sent directly to your email.
              </div>

              <button
                type="button"
                className="chk-gold-pay-btn"
                onClick={() => navigate('/checkout')}
              >
                <span>Checkout</span>
                <FaArrowRight size={13} />
              </button>
            </aside>
          </div>
        )}

        {savedForLater.length > 0 && (
          <div className="chk-card-panel" style={{ marginTop: '1.5rem' }}>
            <h2 style={{ margin: '0 0 1rem', fontSize: '1.1rem', fontWeight: 800 }}>
              Saved for Later ({savedForLater.length})
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              {savedForLater.map((saved, sIdx) => {
                const sid = saved.productId || saved._id || saved.id;
                return (
                  <div
                    key={`saved-page-${sid}-${saved.size || sIdx}`}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '1rem',
                      paddingBottom: '0.85rem',
                      borderBottom: '1px solid var(--chk-border)'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 700 }}>{saved.name}</div>
                      <div style={{ fontSize: '0.82rem', color: 'var(--chk-text-muted)' }}>
                        {saved.size || '250g'}{saved.grind ? ` • ${saved.grind}` : ''} • {currencySymbol} {Number(saved.price || 0).toLocaleString()}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
                      <button
                        type="button"
                        onClick={() => moveToCart(sid, saved.size, saved.grind)}
                        className="chk-promo-apply-btn"
                        style={{ minHeight: '40px', fontSize: '0.84rem' }}
                      >
                        Move to cart
                      </button>
                      <button
                        type="button"
                        onClick={() => removeSavedItem(sid, saved.size, saved.grind)}
                        aria-label={`Remove ${saved.name} from saved items`}
                        style={{ minWidth: '40px', minHeight: '40px', background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer' }}
                      >
                        <FaTrash size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </main>
  );
};

export default CartPage;
