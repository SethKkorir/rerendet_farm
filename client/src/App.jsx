// App.js
import React, { useEffect, useContext, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AppContext } from './context/AppContext';
import Navbar from './components/Navbar/Navbar';
import Footer from './components/Footer/Footer';
import AOS from 'aos';
import 'aos/dist/aos.css';
import './App.css';

// Lazy Load Components
const Hero = lazy(() => import('./components/Hero/Hero'));
const Features = lazy(() => import('./components/Features/Features'));
const About = lazy(() => import('./components/About/About'));
const CoffeeShop = lazy(() => import('./components/CoffeeShop/CoffeeShop'));
const Testimonials = lazy(() => import('./components/Testimonials/Testimonials'));
const Contact = lazy(() => import('./components/Contact/Contact'));
const Newsletter = lazy(() => import('./components/Newsletter/Newsletter'));
const CartSidebar = lazy(() => import('./components/Cart/CartSidebar'));
const PaymentModals = lazy(() => import('./components/Modals/PaymentModal'));
const BackToTop = lazy(() => import('./components/BackToTop/BackToTop'));
const Notification = lazy(() => import('./components/Notification/Notification'));
const AuthModal = lazy(() => import('./components/Auth/AuthModal'));
const SessionLock = lazy(() => import('./components/Auth/SessionLock'));
const ReauthModal = lazy(() => import('./components/Auth/ReauthModal'));
const SeasonalEffects = lazy(() => import('./components/UI/SeasonalEffects'));
const WhatsAppSupport = lazy(() => import('./components/UI/WhatsAppSupport'));
const ProductDetail = lazy(() => import('./components/Product/ProductDetail'));
const AdminLayout = lazy(() => import('./components/Admin/AdminLayout'));
const AdminRoute = lazy(() => import('./components/Admin/AdminRoute'));
import CustomerRoute from './components/ProtectedRoute/CustomerRoute';
const Checkout = lazy(() => import('./components/Checkout/Checkout'));
const CartPage = lazy(() => import('./pages/CartPage'));
const OrderConfirmation = lazy(() => import('./components/OrderConfirmation/OrderConfirmation'));
const OrderTracking = lazy(() => import('./components/OrderTracking/OrderTracking'));
const Orders = lazy(() => import('./pages/Orders'));
const OrderReceipt = lazy(() => import('./components/Checkout/OrderReceipt'));
const Profile = lazy(() => import('./components/Profile/Profile'));
const AccountDashboard = lazy(() => import('./components/Account/AccountDashboard'));
const PolicyPage = lazy(() => import('./pages/PolicyPage'));
const Blog = lazy(() => import('./pages/Blog'));
const BlogPost = lazy(() => import('./pages/BlogPost'));
const TrackOrder = lazy(() => import('./pages/TrackOrder'));
const Unsubscribe = lazy(() => import('./pages/Unsubscribe'));
const Auth = lazy(() => import('./pages/Auth'));
const EmergencySuperGate = lazy(() => import('./pages/EmergencySuperGate'));

// Admin Sub-routes
const Dashboard = lazy(() => import('./components/Admin/Dashboard'));
const OrdersManagement = lazy(() => import('./components/Admin/OrdersManagement'));
const ProductsManagement = lazy(() => import('./components/Admin/ProductsManagement'));
const UsersManagement = lazy(() => import('./components/Admin/UsersManagement'));
const Analytics = lazy(() => import('./components/Admin/Analytics'));
const Settings = lazy(() => import('./components/Admin/Settings'));
const AdminLogin = lazy(() => import('./components/Admin/AdminLogin'));
const ActivityLogs = lazy(() => import('./components/Admin/ActivityLogs'));
const PaymentsManagement = lazy(() => import('./components/Admin/PaymentsManagement'));
const ContactsManagement = lazy(() => import('./components/Admin/ContactsManagement'));
const Marketing = lazy(() => import('./components/Admin/Marketing'));
const AdsManagement = lazy(() => import('./components/Admin/AdsManagement'));
const CouponManagement = lazy(() => import('./components/Admin/CouponManagement'));
const BlogManagement = lazy(() => import('./components/Admin/BlogManagement'));
const Documentation = lazy(() => import('./components/Admin/Documentation'));
const InvoicesManagement = lazy(() => import('./components/Admin/Finance/InvoicesManagement'));
const CreateInvoice = lazy(() => import('./components/Admin/Finance/CreateInvoice'));
const SingleInvoice = lazy(() => import('./components/Admin/Finance/SingleInvoice'));
const TransactionsManagement = lazy(() => import('./components/Admin/Finance/TransactionsManagement'));

// HARDENED UPGRADE GAPS COMPONENTS
const LazyInventoryHealth = lazy(() => import('./components/Admin/InventoryHealth'));
const LazyOperationalControls = lazy(() => import('./components/Admin/OperationalControlsHardened'));

import BrandLoader from './components/UI/BrandLoader';
import MaintenanceMode from './components/UI/MaintenanceMode';

const PageLoader = () => <BrandLoader fullScreen />;

const OrderConfirmationRedirect = () => {
  const { id } = useParams();
  const location = useLocation();
  return <Navigate to={`/track-order/${id}${location.search}`} state={location.state} replace />;
};

function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const { settingsLoading, authLoading, isAdmin, showAuthModal, setShowAuthModal, authView, globalMaintenance, publicSettings } = useContext(AppContext);

  // When auth is triggered anywhere, navigate to the dedicated in-page auth route (above: Navbar, below: Footer)
  useEffect(() => {
    if (showAuthModal) {
      setShowAuthModal(false);
      navigate(authView === 'signup' ? '/signup' : '/login');
    }
  }, [showAuthModal, authView, navigate, setShowAuthModal]);



  // Scroll to top or specific target on every route change
  useEffect(() => {
    if (location.state?.scrollTo) {
      const targetId = location.state.scrollTo;
      setTimeout(() => {
        const element = document.getElementById(targetId);
        if (element) {
          element.scrollIntoView({ behavior: 'smooth' });
        }
      }, 150);
      window.history.replaceState({}, document.title);
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [location.pathname, location.state]);

  // Dynamic SEO & Google Search Console Verification Meta Injection
  useEffect(() => {
    if (!publicSettings?.seo) return;
    const { metaTitle, metaDescription, keywords, googleSiteVerification } = publicSettings.seo;

    if (metaTitle && !location.pathname.startsWith('/admin')) {
      document.title = metaTitle;
    }

    if (metaDescription) {
      let descMeta = document.querySelector('meta[name="description"]');
      if (!descMeta) {
        descMeta = document.createElement('meta');
        descMeta.name = 'description';
        document.head.appendChild(descMeta);
      }
      descMeta.content = metaDescription;
    }

    if (keywords) {
      let kwMeta = document.querySelector('meta[name="keywords"]');
      if (!kwMeta) {
        kwMeta = document.createElement('meta');
        kwMeta.name = 'keywords';
        document.head.appendChild(kwMeta);
      }
      kwMeta.content = keywords;
    }

    if (googleSiteVerification) {
      let gscMeta = document.querySelector('meta[name="google-site-verification"]');
      if (!gscMeta) {
        gscMeta = document.createElement('meta');
        gscMeta.name = 'google-site-verification';
        document.head.appendChild(gscMeta);
      }
      gscMeta.content = googleSiteVerification;
    }
  }, [publicSettings?.seo, location.pathname]);

  useEffect(() => {
    AOS.init({ duration: 800, once: true, easing: 'ease-in-out' });

    // Performance: Use IntersectionObserver instead of scroll listener for animations
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('active');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1 });

    document.querySelectorAll('.fade-in').forEach(el => observer.observe(el));

    return () => observer.disconnect();
  }, []);

  const isAdminRoute = location.pathname.startsWith('/admin');
  const isPortalRoute = location.pathname.startsWith('/account') || location.pathname.startsWith('/profile');
  const isEmergencyRoute = location.pathname.startsWith('/emergency');

  if (globalMaintenance && !isAdminRoute && !isAdmin && !isEmergencyRoute) {
    return <MaintenanceMode publicSettings={publicSettings} />;
  }

  // Wait for initial public settings on cold visit so Hero/About/Contact/Logo never flash dummy defaults
  if (settingsLoading && !publicSettings && !isAdminRoute && !isEmergencyRoute) {
    return <PageLoader />;
  }

  return (
    <div className="App" style={{ position: 'relative' }}>
      <Suspense fallback={<PageLoader />}>
        <Notification />
        <SessionLock />
        <ReauthModal />
        <SeasonalEffects />
        
        {!isAdminRoute && !isEmergencyRoute && <Navbar />}

        <Routes>
          {/* Dedicated Independent Emergency Super Gate */}
          <Route path="/emergency/super-gate" element={<EmergencySuperGate />} />
          <Route path="/" element={
            <>
              <main style={{ position: 'relative' }}>
                <Hero />
                <CoffeeShop />
                <Features />
                <About />
                <Testimonials />
                <Contact />
                <Newsletter />
              </main>
            </>
          } />

          <Route path="/product/:slug" element={<ProductDetail />} />
          <Route path="/cart" element={<CartPage />} />
          <Route path="/checkout" element={<Checkout />} />
          <Route path="/login" element={<Auth defaultView="login" />} />
          <Route path="/signup" element={<Auth defaultView="signup" />} />
          <Route path="/reset-password" element={<Auth defaultView="reset-password" />} />
          <Route path="/auth" element={<Auth defaultView="login" />} />
          <Route path="/order-confirmation/:id" element={<OrderConfirmationRedirect />} />
          <Route path="/order-receipt/:id" element={<OrderReceipt />} />
          <Route path="/orders" element={<Navigate to="/account?tab=orders" replace />} />
          <Route path="/profile" element={<CustomerRoute><AccountDashboard /></CustomerRoute>} />
          <Route path="/account" element={<CustomerRoute><AccountDashboard /></CustomerRoute>} />
          <Route path="/account/*" element={<CustomerRoute><AccountDashboard /></CustomerRoute>} />
          <Route path="/blog" element={<Blog />} />
          <Route path="/blog/:slug" element={<BlogPost />} />
          <Route path="/track-order" element={<TrackOrder />} />
          <Route path="/track-order/:id" element={<OrderTracking />} />
          <Route path="/order-tracking/:id" element={<OrderTracking />} />
          <Route path="/unsubscribe" element={<Unsubscribe />} />
          <Route path="/privacy-policy" element={<PolicyPage type="privacyPolicy" title="Privacy Policy" />} />
          <Route path="/terms-conditions" element={<PolicyPage type="termsConditions" title="Terms & Conditions" />} />
          <Route path="/refund-policy" element={<PolicyPage type="refundPolicy" title="Refund Policy" />} />
          <Route path="/shipping-policy" element={<PolicyPage type="shippingPolicy" title="Shipping & Delivery" />} />

          {/* Admin Routes (Code Splitted Bundle) */}
          <Route path={`/admin/${import.meta.env.VITE_ADMIN_PATH_SEGMENT || 'admin'}/login`} element={<AdminLogin />} />
          <Route path="/admin/*" element={
            <AdminRoute>
              <AdminLayout>
                <Suspense fallback={<PageLoader />}>
                  <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/orders" element={<OrdersManagement />} />
                    <Route path="/products" element={<ProductsManagement />} />
                    <Route path="/inventory-health" element={<Navigate to="/admin/products?tab=inventory" replace />} />
                    <Route path="/invoices" element={<InvoicesManagement />} />
                    <Route path="/invoices/new" element={<CreateInvoice />} />
                    <Route path="/invoices/:id" element={<SingleInvoice />} />
                    <Route path="/transactions" element={<TransactionsManagement />} />
                    <Route path="/transactions/:id" element={<TransactionsManagement />} />
                    <Route path="/users" element={<UsersManagement />} />
                    <Route path="/analytics" element={<Analytics />} />
                    <Route path="/settings" element={<Settings />} />
                    <Route path="/controls" element={
                      <Suspense fallback={<PageLoader />}><LazyOperationalControls /></Suspense>
                    } />
                    <Route path="/sessions" element={<Navigate to="/admin/logs?tab=sessions" replace />} />
                    <Route path="/payments" element={<Navigate to="/admin/transactions" replace />} />
                    <Route path="/logs" element={<ActivityLogs />} />
                    <Route path="/audit-feed" element={<Navigate to="/admin/logs?tab=activity" replace />} />
                    <Route path="/contacts" element={<ContactsManagement />} />
                    <Route path="/marketing" element={<Marketing />} />
                    <Route path="/ads" element={<AdsManagement />} />
                    <Route path="/coupons" element={<CouponManagement />} />
                    <Route path="/blogs" element={<BlogManagement />} />
                    <Route path="/documentation" element={<Documentation />} />
                  </Routes>
                </Suspense>
              </AdminLayout>
            </AdminRoute>
          } />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>

        {!isAdminRoute && !isEmergencyRoute && !isPortalRoute && <Footer />}

        {!isAdminRoute && !isEmergencyRoute && !isPortalRoute && (
          <>
            <CartSidebar />
            <PaymentModals />
            <BackToTop />
            <WhatsAppSupport />
          </>
        )}
      </Suspense>
    </div>
  );
}

export default App;