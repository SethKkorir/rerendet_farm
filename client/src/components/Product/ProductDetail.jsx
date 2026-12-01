// ProductDetail.jsx
import React, { useState, useEffect, useContext } from 'react';
import { useParams, Link } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { motion } from 'framer-motion';
import { FaShoppingBag, FaArrowLeft, FaLeaf, FaShieldAlt, FaTruck } from 'react-icons/fa';
import { isProductOutOfStock } from '../../utils/stockValidator';
import { trackFunnelEvent } from '../../utils/funnelTracker';
// import FlavorChart from './FlavorChart'; // hidden for now
import './ProductDetail.css';

const ProductDetail = () => {
    const { slug } = useParams();
    const { addToCart, showAlert, user } = useContext(AppContext);
    const [product, setProduct] = useState(null);
    const [loading, setLoading] = useState(true);
    const [selectedSize, setSelectedSize] = useState('');
    const [selectedGrind, setSelectedGrind] = useState('Beans');
    const [addingToCart, setAddingToCart] = useState(false);
    const [restockEmail, setRestockEmail] = useState(user?.email || '');
    const [submittingRestock, setSubmittingRestock] = useState(false);
    const [subscribedRestock, setSubscribedRestock] = useState(false);

    useEffect(() => {
        const fetchProduct = async () => {
            try {
                setLoading(true);
                const res = await fetch(`/api/products/slug/${slug}`);
                if (!res.ok) throw new Error('Product not found');
                const result = await res.json();
                if (result.success) {
                    setProduct(result.data);
                    if (result.data?._id) {
                        trackFunnelEvent('product_viewed', { productId: result.data._id });
                    }
                    if (result.data.sizes?.length > 0) {
                        setSelectedSize(result.data.sizes[0].size);
                    }
                    if (result.data.defaultGrind || result.data.grindOptions?.length > 0) {
                        setSelectedGrind(result.data.defaultGrind || result.data.grindOptions[0]);
                    }
                } else {
                    showAlert('Product not found', 'error');
                }
            } catch (err) {
                console.error(err);
                showAlert('Failed to load product', 'error');
            } finally {
                setLoading(false);
            }
        };
        fetchProduct();
    }, [slug, showAlert]);

    const isOutOfStock = isProductOutOfStock(product);
    const isCoffee = Boolean(product?.roastLevel || (product?.flavorNotes && product.flavorNotes.length > 0) || product?.category === 'coffee-beans' || (product?.grindOptions && product.grindOptions.length > 0));
    const availableGrinds = product?.grindOptions?.length > 0 ? product.grindOptions : ['Beans', 'Ground'];

    const handleAddToCart = async () => {
        if (!selectedSize || !product) return;
        if (isOutOfStock) {
            showAlert(`"${product.name}" is currently out of stock and cannot be added to cart.`, 'error');
            import('../../api/api').then(m => m.reportOutOfStock(product._id)).catch(() => {});
            return;
        }

        setAddingToCart(true);
        try {
            const sizeOption = product.sizes.find(s => s.size === selectedSize);
            await addToCart({ ...product, price: sizeOption.price }, 1, selectedSize, isCoffee ? selectedGrind : undefined);
        } catch (err) {
            console.error(err);
        } finally {
            setAddingToCart(false);
        }
    };

    const handleRestockSubscribe = async (e) => {
        e.preventDefault();
        if (!restockEmail || !product) return;
        setSubmittingRestock(true);
        try {
            const res = await fetch(`/api/products/${product._id}/restock-subscribe`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: restockEmail })
            });
            const data = await res.json();
            if (data.success) {
                setSubscribedRestock(true);
                showAlert(data.message, 'success');
            } else {
                showAlert(data.message || 'Subscription failed', 'error');
            }
        } catch (err) {
            console.error(err);
            showAlert('Failed to subscribe for restock alerts', 'error');
        } finally {
            setSubmittingRestock(false);
        }
    };

    if (loading) {
        return (
            <div className="product-detail-page">
                <div className="container">
                    <div className="scand-skeleton-name" style={{ width: '130px', height: '20px', marginBottom: '24px' }} />
                    <div className="product-detail-grid product-detail-grid--skeleton">
                        <div className="product-images" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <div className="scand-skeleton-pouch" style={{ width: '220px', height: '320px', margin: 0 }} />
                        </div>
                        <div className="product-info">
                            <div className="scand-skeleton-name" style={{ width: '80%', height: '36px', marginBottom: '12px' }} />
                            <div className="scand-skeleton-flavor" style={{ width: '45%', height: '18px', marginBottom: '24px' }} />
                            <div className="scand-skeleton-price" style={{ width: '140px', height: '32px', marginBottom: '30px' }} />
                            <div style={{ display: 'flex', gap: '10px', marginBottom: '30px' }}>
                                <div className="scand-skeleton-btn" style={{ width: '70px', height: '36px' }} />
                                <div className="scand-skeleton-btn" style={{ width: '70px', height: '36px' }} />
                                <div className="scand-skeleton-btn" style={{ width: '70px', height: '36px' }} />
                            </div>
                            <div className="scand-skeleton-btn" style={{ width: '100%', height: '52px', borderRadius: '14px' }} />
                        </div>
                    </div>
                </div>
            </div>
        );
    }
    if (!product) return <div className="not-found">Coffee not found. <Link to="/">Back to shop</Link></div>;

    const selectedOption = product.sizes?.find(s => s.size === selectedSize) || product.sizes?.[0];
    const currentPrice = selectedOption?.price || product.price || 0;
    const originalPrice = selectedOption?.originalPrice || product.compareAtPrice || null;
    const hasDiscount = originalPrice && Number(originalPrice) > Number(currentPrice);
    const discountPct = hasDiscount ? Math.round(((Number(originalPrice) - Number(currentPrice)) / Number(originalPrice)) * 100) : 0;

    return (
        <motion.div
            className="product-detail-page"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
        >
            <div className="container">
                <Link to="/" className="back-link"><FaArrowLeft /> Back to Shop</Link>

                <div className="product-detail-grid">
                    {/* Left: Images */}
                    <div className="product-images">
                        <img src={product.images?.[0]?.url || '/default-coffee.jpg'} alt={product.name} className="main-img" />
                    </div>

                    {/* Right: Info */}
                    <div className="product-info">
                        {product.discountBadge && (
                            <div className="product-badges">
                                <span className="badge discount" style={{ background: '#ef4444', color: '#fff', fontWeight: 800 }}>
                                    🔥 {product.discountBadge}
                                </span>
                            </div>
                        )}

                        <h1>{product.name}</h1>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', margin: '0.4rem 0 1rem' }}>
                            <span className="origin" style={{ margin: 0, fontWeight: 600 }}>📍 {product.origin || 'Bomet County, Kenya'}</span>
                            {product.roastLevel && (
                                <span style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                    background: 'rgba(212, 175, 55, 0.15)',
                                    color: '#8B5A2B',
                                    border: '1px solid rgba(212, 175, 55, 0.35)',
                                    padding: '0.25rem 0.65rem',
                                    borderRadius: '9999px',
                                    fontSize: '0.82rem',
                                    fontWeight: 700
                                }}>
                                    ☕ {product.roastLevel}
                                </span>
                            )}
                        </div>

                        <div className="price-tag" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                            {hasDiscount && (
                                <s style={{ color: '#9ca3af', fontSize: '1.1rem', textDecoration: 'line-through' }}>
                                    KES {Number(originalPrice).toLocaleString()}
                                </s>
                            )}
                            <span style={{ fontSize: '1.75rem', fontWeight: 900 }}>
                                <span className="currency">KES</span> {currentPrice.toLocaleString()}
                            </span>
                            {hasDiscount && (
                                <span style={{ background: 'rgba(239, 68, 68, 0.12)', color: '#ef4444', padding: '0.2rem 0.5rem', borderRadius: '6px', fontSize: '0.8rem', fontWeight: 800 }}>
                                    Save {discountPct}%
                                </span>
                            )}
                        </div>

                        <div className="description">
                            <h3 className="desc-heading">About This Coffee:</h3>
                            <p>{product.description}</p>
                        </div>

                        {product.flavorNotes && product.flavorNotes.length > 0 && (
                            <div className="product-flavor-notes-detail">
                                <h3 className="desc-heading">Tasting & Flavor Notes:</h3>
                                <div className="flavor-pills-list">
                                    {product.flavorNotes.map((note, idx) => (
                                        <span key={idx} className="flavor-badge-detail">✨ {note}</span>
                                    ))}
                                </div>
                            </div>
                        )}

                        {product.categoryAttributes && Object.keys(product.categoryAttributes).length > 0 && (
                            <div className="category-attributes-display">
                                <h3 className="desc-heading">Farm & Processing Attributes:</h3>
                                <ul>
                                    {Object.entries(product.categoryAttributes).map(([key, val]) => (
                                        <li key={key}>
                                            <strong>{key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/g, ' $1')}:</strong> {typeof val === 'boolean' ? (val ? 'Yes' : 'No') : val.toString()}
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {product.sizes?.length > 0 && (
                            <div className="size-selector">
                                <h3>Select Size:</h3>
                                <div className="size-options">
                                    {product.sizes.map(s => (
                                        <button
                                            key={s.size}
                                            className={`size-btn ${selectedSize === s.size ? 'active' : ''}`}
                                            onClick={() => setSelectedSize(s.size)}
                                        >
                                            {s.size}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {isCoffee && (
                            <div className="grind-selector" style={{ marginTop: '1.25rem' }}>
                                <h3 className="desc-heading" style={{ marginBottom: '0.6rem' }}>Select Coffee Format (Beans / Ground):</h3>
                                <div className="grind-options-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: '0.5rem' }}>
                                    {availableGrinds.map(g => (
                                        <button
                                            key={g}
                                            type="button"
                                            className={`grind-btn ${selectedGrind === g ? 'active' : ''}`}
                                            onClick={() => setSelectedGrind(g)}
                                            style={{
                                                padding: '0.65rem 0.75rem',
                                                borderRadius: '8px',
                                                border: selectedGrind === g ? '2px solid #D4AF37' : '1px solid #e2e8f0',
                                                background: selectedGrind === g ? 'rgba(212, 175, 55, 0.12)' : '#fff',
                                                color: selectedGrind === g ? '#8B5A2B' : '#334155',
                                                fontWeight: selectedGrind === g ? '700' : '500',
                                                fontSize: '0.88rem',
                                                cursor: 'pointer',
                                                transition: 'all 0.15s ease'
                                            }}
                                        >
                                            {g}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        {isOutOfStock ? (
                            <div className="out-of-stock-section" style={{ marginTop: '1.5rem', padding: '1.25rem', background: 'rgba(239, 68, 68, 0.08)', borderRadius: '12px', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#ef4444', fontWeight: 'bold', marginBottom: '0.5rem' }}>
                                    <span>⚠️ Currently Out of Stock</span>
                                </div>
                                <p style={{ fontSize: '0.9rem', color: '#666', marginBottom: '1rem' }}>
                                    We are roasting a new batch of this coffee! Enter your email below to get notified as soon as it is back in stock.
                                </p>
                                {!subscribedRestock ? (
                                    <form onSubmit={handleRestockSubscribe} style={{ display: 'flex', gap: '8px' }}>
                                        <input
                                            type="email"
                                            placeholder="Enter your email address"
                                            value={restockEmail}
                                            onChange={e => setRestockEmail(e.target.value)}
                                            required
                                            style={{ flex: 1, padding: '10px 14px', borderRadius: '8px', border: '1px solid #ccc', fontSize: '0.9rem' }}
                                        />
                                        <button
                                            type="submit"
                                            disabled={submittingRestock}
                                            style={{ background: '#6b4226', color: '#fff', border: 'none', borderRadius: '8px', padding: '10px 18px', fontWeight: 'bold', cursor: 'pointer' }}
                                        >
                                            {submittingRestock ? 'Subscribing...' : '🔔 Notify Me'}
                                        </button>
                                    </form>
                                ) : (
                                    <div style={{ color: '#10b981', fontWeight: 'bold', fontSize: '0.9rem' }}>
                                        ✓ Subscribed! We will email you the moment fresh stock arrives.
                                    </div>
                                )}
                            </div>
                        ) : (
                            <button
                                className="add-cart-btn"
                                onClick={handleAddToCart}
                                disabled={addingToCart}
                                style={{ minHeight: '48px' }}
                            >
                                <FaShoppingBag /> {addingToCart ? 'Adding...' : 'Add to Cart'}
                            </button>
                        )}

                        <div
                            className="product-payment-methods-bar"
                            aria-label="Accepted payment methods"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.6rem',
                                flexWrap: 'wrap',
                                marginTop: '1rem',
                                padding: '0.65rem 0.85rem',
                                borderRadius: '10px',
                                background: 'rgba(16, 185, 129, 0.07)',
                                border: '1px solid rgba(16, 185, 129, 0.22)'
                            }}
                        >
                            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#065f46', letterSpacing: '0.03em' }}>
                                PAY EASILY WITH:
                            </span>
                            <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                background: '#16a34a',
                                color: '#ffffff',
                                fontWeight: 800,
                                fontSize: '0.74rem',
                                padding: '3px 9px',
                                borderRadius: '6px',
                                letterSpacing: '0.03em'
                            }}>
                                M-PESA TILL / STK
                            </span>
                            <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                background: '#0f5132',
                                color: '#FAF7F2',
                                fontWeight: 700,
                                fontSize: '0.74rem',
                                padding: '3px 9px',
                                borderRadius: '6px',
                                letterSpacing: '0.03em'
                            }}>
                                M-PESA PAYBILL
                            </span>
                        </div>

                        <div className="product-features-mini">
                            {product.category === 'coffee-beans' ? (
                                <div className="f-item"><FaLeaf /> Freshly Roasted</div>
                            ) : (
                                <div className="f-item"><FaLeaf /> Premium Quality</div>
                            )}
                            <div className="f-item"><FaShieldAlt /> Secure Checkout</div>
                            <div className="f-item"><FaTruck /> Fast Delivery</div>
                        </div>
                    </div>
                </div>

                {/* Bottom Sections */}
                <div className="product-extra-info">
                    {/* Flavor profile hidden for now
                {product.flavorProfiles && (
                    <div className="flavor-profile-section">
                        <h2>Flavor Radar</h2>
                        <FlavorChart flavorProfiles={product.flavorProfiles} />
                    </div>
                )}
                */}
                </div>
            </div>
        </motion.div>
    );
};

export default ProductDetail;
