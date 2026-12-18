import React, { useEffect, useState, useContext, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import confetti from 'canvas-confetti';
import { AppContext } from '../../context/AppContext';
import { FaTimes, FaCheck, FaCopy } from 'react-icons/fa';
import './SeasonalEffects.css';

const FIREWORK_PALETTES = [
    ['#D4AF37', '#FDE68A', '#FFFBEB'], // Champagne Gold
    ['#F43F5E', '#FBBF24', '#FFFFFF'], // Ruby & Gold
    ['#38BDF8', '#A78BFA', '#F8FAFC'], // Midnight Sky & Violet
    ['#10B981', '#FDE047', '#FFFFFF'], // Highland Emerald & Gold
    ['#FB923C', '#F472B6', '#FFFBEB'], // Warm Rose & Amber
];

/**
 * Realistic multi-depth falling snow with real snowbank accumulation sitting along the bottom edge.
 * Lightweight single-canvas 60fps renderer — pauses when tab is hidden, crisp on Light & Dark modes.
 */
const RealisticSnowLayer = () => {
    const canvasRef = useRef(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return undefined;
        const ctx = canvas.getContext('2d');
        if (!ctx) return undefined;

        const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        let width = window.innerWidth;
        let height = window.innerHeight;
        let dpr = Math.min(window.devicePixelRatio || 1, 2);
        const colStep = 4; // 4px per snowbank height column for smooth organic drifts
        let cols = Math.ceil(width / colStep) + 2;
        let snowHeights = new Float32Array(cols);
        let backDriftOffsets = new Float32Array(cols);
        let maxSnowHeight = width < 640 ? 24 : 38;

        const seedInitialSnowbank = () => {
            cols = Math.ceil(width / colStep) + 2;
            maxSnowHeight = width < 640 ? 24 : 38;
            snowHeights = new Float32Array(cols);
            backDriftOffsets = new Float32Array(cols);
            const baseDepth = width < 640 ? 9 : 13;

            for (let i = 0; i < cols; i++) {
                const t = i / Math.max(cols - 1, 1);
                // Natural gentle rolling hills along the bottom edge
                const wave1 = Math.sin(t * Math.PI * 3.2 + 0.6) * 4.2;
                const wave2 = Math.cos(t * Math.PI * 7.5 + 1.4) * 2.1;
                const edgeLift = Math.pow(Math.abs(t - 0.5) * 2, 2.2) * (width < 640 ? 4 : 7);
                snowHeights[i] = Math.max(5, baseDepth + wave1 + wave2 + edgeLift);

                const backWave = Math.sin(t * Math.PI * 2.4 + 2.1) * 4.5 + Math.cos(t * Math.PI * 5.8) * 2.2;
                backDriftOffsets[i] = Math.max(3, 5 + backWave);
            }
        };

        const resize = () => {
            width = window.innerWidth;
            height = window.innerHeight;
            dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.floor(width * dpr);
            canvas.height = Math.floor(height * dpr);
            canvas.style.width = `${width}px`;
            canvas.style.height = `${height}px`;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            seedInitialSnowbank();
        };

        resize();

        // Pre-render 3 soft radial snowflake sprites for ultra-fast, realistic rendering
        const makeFlakeSprite = (size, innerAlpha, midAlpha) => {
            const c = document.createElement('canvas');
            const s = size * 2;
            c.width = s;
            c.height = s;
            const g = c.getContext('2d');
            const grad = g.createRadialGradient(size, size, 0, size, size, size);
            grad.addColorStop(0, `rgba(255, 255, 255, ${innerAlpha})`);
            grad.addColorStop(0.45, `rgba(241, 248, 255, ${midAlpha})`);
            grad.addColorStop(1, 'rgba(226, 240, 255, 0)');
            g.fillStyle = grad;
            g.beginPath();
            g.arc(size, size, size, 0, Math.PI * 2);
            g.fill();
            return c;
        };

        const sprites = [
            makeFlakeSprite(4, 0.72, 0.28),  // Far depth
            makeFlakeSprite(7, 0.9, 0.42),   // Mid depth
            makeFlakeSprite(11, 0.96, 0.5),  // Near soft glowing flake
        ];

        const flakeCount = width < 640 ? 68 : 135;
        const createFlake = (randomY = false) => {
            const layerRoll = Math.random();
            const layer = layerRoll < 0.48 ? 0 : layerRoll < 0.85 ? 1 : 2;
            const radius = layer === 0
                ? 1.1 + Math.random() * 1.1
                : layer === 1
                    ? 2.0 + Math.random() * 1.5
                    : 3.2 + Math.random() * 2.0;

            return {
                x: Math.random() * width,
                y: randomY ? Math.random() * height : -12 - Math.random() * 40,
                r: radius,
                layer,
                vy: (layer === 0 ? 0.35 : layer === 1 ? 0.72 : 1.15) + Math.random() * 0.42,
                vx: (Math.random() - 0.5) * 0.35,
                swayAmp: (layer === 0 ? 0.25 : layer === 1 ? 0.5 : 0.75) + Math.random() * 0.35,
                swayFreq: 0.008 + Math.random() * 0.014,
                phase: Math.random() * Math.PI * 2,
                opacity: layer === 0 ? 0.48 + Math.random() * 0.25 : layer === 1 ? 0.68 + Math.random() * 0.24 : 0.78 + Math.random() * 0.2,
            };
        };

        const flakes = Array.from({ length: flakeCount }, () => createFlake(true));

        // Subtle crystalline glints on the settled snowbank
        const glints = Array.from({ length: width < 640 ? 14 : 28 }, () => ({
            t: Math.random(),
            depthFrac: 0.18 + Math.random() * 0.58,
            phase: Math.random() * Math.PI * 2,
            speed: 0.018 + Math.random() * 0.025,
            size: 0.8 + Math.random() * 1.1,
        }));

        const depositSnow = (x, amount) => {
            const centerCol = Math.max(0, Math.min(cols - 1, Math.round(x / colStep)));
            const spread = 4;
            for (let d = -spread; d <= spread; d++) {
                const idx = centerCol + d;
                if (idx >= 0 && idx < cols) {
                    const weight = Math.cos((d / (spread + 1)) * (Math.PI / 2));
                    snowHeights[idx] = Math.min(maxSnowHeight, snowHeights[idx] + amount * weight);
                }
            }
        };

        // Smooth lateral settling so mounds look soft and natural
        const settleSnowbank = () => {
            for (let i = 1; i < cols - 1; i++) {
                const avg = (snowHeights[i - 1] + snowHeights[i] * 6 + snowHeights[i + 1]) / 8;
                snowHeights[i] = avg;
            }
        };

        const drawSnowbank = (tick) => {
            // Back softer translucent snowbank layer for depth
            ctx.beginPath();
            ctx.moveTo(0, height);
            for (let i = 0; i < cols; i++) {
                const x = i * colStep;
                const y = height - (snowHeights[i] + backDriftOffsets[i]);
                if (i === 0) ctx.lineTo(x, y);
                else {
                    const prevX = (i - 1) * colStep;
                    const prevY = height - (snowHeights[i - 1] + backDriftOffsets[i - 1]);
                    ctx.quadraticCurveTo(prevX, prevY, (prevX + x) * 0.5, (prevY + y) * 0.5);
                }
            }
            ctx.lineTo(width, height);
            ctx.closePath();
            const backGrad = ctx.createLinearGradient(0, height - maxSnowHeight - 12, 0, height);
            backGrad.addColorStop(0, 'rgba(226, 238, 250, 0.58)');
            backGrad.addColorStop(1, 'rgba(203, 220, 238, 0.72)');
            ctx.fillStyle = backGrad;
            ctx.fill();

            // Foreground main snowbank
            ctx.beginPath();
            ctx.moveTo(0, height);
            for (let i = 0; i < cols; i++) {
                const x = i * colStep;
                const y = height - snowHeights[i];
                if (i === 0) ctx.lineTo(x, y);
                else {
                    const prevX = (i - 1) * colStep;
                    const prevY = height - snowHeights[i - 1];
                    ctx.quadraticCurveTo(prevX, prevY, (prevX + x) * 0.5, (prevY + y) * 0.5);
                }
            }
            ctx.lineTo(width, height);
            ctx.closePath();

            const frontGrad = ctx.createLinearGradient(0, height - maxSnowHeight, 0, height);
            frontGrad.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
            frontGrad.addColorStop(0.55, 'rgba(241, 247, 255, 0.94)');
            frontGrad.addColorStop(1, 'rgba(219, 232, 246, 0.95)');
            ctx.fillStyle = frontGrad;
            ctx.fill();

            // Soft crisp frost rim line along the top contour (keeps snowbank legible on light mode too)
            ctx.beginPath();
            for (let i = 0; i < cols; i++) {
                const x = i * colStep;
                const y = height - snowHeights[i];
                if (i === 0) ctx.moveTo(x, y);
                else {
                    const prevX = (i - 1) * colStep;
                    const prevY = height - snowHeights[i - 1];
                    ctx.quadraticCurveTo(prevX, prevY, (prevX + x) * 0.5, (prevY + y) * 0.5);
                }
            }
            ctx.strokeStyle = 'rgba(186, 208, 230, 0.55)';
            ctx.lineWidth = 1.2;
            ctx.stroke();

            // Subtle frost sparkles on the settled snow
            for (let i = 0; i < glints.length; i++) {
                const gl = glints[i];
                const alpha = Math.max(0, Math.sin(tick * gl.speed + gl.phase)) * 0.65;
                if (alpha < 0.08) continue;
                const col = Math.min(cols - 1, Math.floor(gl.t * cols));
                const gx = gl.t * width;
                const gy = height - snowHeights[col] * gl.depthFrac;
                ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(2)})`;
                ctx.beginPath();
                ctx.arc(gx, gy, gl.size, 0, Math.PI * 2);
                ctx.fill();
            }
        };

        let rafId = null;
        let tick = 0;

        const render = () => {
            if (!document.hidden) {
                tick += 1;
                ctx.clearRect(0, 0, width, height);

                // Gentle organic wind that shifts slowly over time
                const wind = Math.sin(tick * 0.0045) * 0.45 + Math.cos(tick * 0.0018) * 0.22;

                if (!reducedMotion) {
                    for (let i = 0; i < flakes.length; i++) {
                        const f = flakes[i];
                        f.y += f.vy;
                        f.x += f.vx + wind * (0.4 + f.layer * 0.35) + Math.sin(tick * f.swayFreq + f.phase) * f.swayAmp;

                        // Wrap horizontally
                        if (f.x > width + 14) f.x = -10;
                        if (f.x < -14) f.x = width + 10;

                        // Check landing on the snowbank
                        const col = Math.max(0, Math.min(cols - 1, Math.round(f.x / colStep)));
                        const groundY = height - snowHeights[col] + 2;

                        if (f.y >= groundY) {
                            depositSnow(f.x, f.layer === 2 ? 0.16 : f.layer === 1 ? 0.1 : 0.05);
                            Object.assign(f, createFlake(false));
                            continue;
                        }

                        ctx.globalAlpha = f.opacity;
                        const sprite = sprites[f.layer];
                        const drawSize = f.r * 2.4;
                        ctx.drawImage(sprite, f.x - drawSize * 0.5, f.y - drawSize * 0.5, drawSize, drawSize);
                    }
                    ctx.globalAlpha = 1;

                    if (tick % 18 === 0) {
                        settleSnowbank();
                    }
                }

                drawSnowbank(tick);
            }

            if (!reducedMotion) {
                rafId = window.requestAnimationFrame(render);
            }
        };

        render();
        window.addEventListener('resize', resize);

        return () => {
            if (rafId) window.cancelAnimationFrame(rafId);
            window.removeEventListener('resize', resize);
        };
    }, []);

    return <canvas ref={canvasRef} className="seasonal-snow-canvas" aria-hidden="true" />;
};

/**
 * New Year / Fireworks Celebration Layer powered by canvas-confetti.
 */
const NewYearFireworksLayer = ({ theme }) => {
    const canvasRef = useRef(null);

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !theme) return undefined;

        const fire = confetti.create(canvas, {
            resize: true,
            useWorker: false,
        });

        let intervalId = null;
        const timeoutIds = [];
        let cycle = 0;

        const fireSideCannons = () => {
            const isMobile = window.innerWidth < 640;
            const cannonColors = ['#D4AF37', '#FDE68A', '#FFFFFF', '#F43F5E'];
            fire({
                particleCount: isMobile ? 20 : 34,
                angle: 60,
                spread: 58,
                startVelocity: isMobile ? 38 : 52,
                ticks: 90,
                gravity: 0.9,
                scalar: 0.95,
                origin: { x: 0, y: 0.78 },
                colors: cannonColors,
                shapes: ['star', 'circle', 'square'],
                disableForReducedMotion: true,
            });
            fire({
                particleCount: isMobile ? 20 : 34,
                angle: 120,
                spread: 58,
                startVelocity: isMobile ? 38 : 52,
                ticks: 90,
                gravity: 0.9,
                scalar: 0.95,
                origin: { x: 1, y: 0.78 },
                colors: cannonColors,
                shapes: ['star', 'circle', 'square'],
                disableForReducedMotion: true,
            });
        };

        const popSkyFirework = () => {
            if (document.hidden) return;
            const isMobile = window.innerWidth < 640;
            const colors = FIREWORK_PALETTES[cycle % FIREWORK_PALETTES.length];
            const x = 0.16 + Math.random() * 0.68;
            const y = 0.14 + Math.random() * 0.34;
            cycle += 1;

            fire({
                particleCount: isMobile ? 28 : 46,
                startVelocity: isMobile ? 22 : 30,
                spread: 360,
                ticks: 72,
                decay: 0.91,
                gravity: 0.72,
                scalar: 0.95,
                origin: { x, y },
                colors,
                shapes: ['star', 'circle'],
                disableForReducedMotion: true,
            });

            const innerId = window.setTimeout(() => {
                if (document.hidden) return;
                fire({
                    particleCount: isMobile ? 12 : 18,
                    startVelocity: isMobile ? 12 : 16,
                    spread: 360,
                    ticks: 52,
                    decay: 0.92,
                    gravity: 0.65,
                    scalar: 0.65,
                    origin: { x, y },
                    colors: ['#FFFFFF', '#FEF08A'],
                    shapes: ['circle'],
                    disableForReducedMotion: true,
                });
            }, 120);
            timeoutIds.push(innerId);

            if (cycle % 4 === 0) {
                const cannonId = window.setTimeout(() => {
                    if (!document.hidden) fireSideCannons();
                }, 260);
                timeoutIds.push(cannonId);
            }
        };

        fireSideCannons();
        timeoutIds.push(window.setTimeout(popSkyFirework, 360));
        intervalId = window.setInterval(popSkyFirework, 1150);

        return () => {
            if (intervalId) window.clearInterval(intervalId);
            timeoutIds.forEach((id) => window.clearTimeout(id));
            try {
                fire.reset();
            } catch {}
        };
    }, [theme]);

    return <canvas ref={canvasRef} className="seasonal-confetti-canvas" aria-hidden="true" />;
};

const SeasonalEffects = () => {
    const location = useLocation();
    const { publicSettings } = useContext(AppContext);
    const [activeTheme, setActiveTheme] = useState(null); // 'christmas' | 'newyear' | 'fireworks' | null
    const [bannerDismissed, setBannerDismissed] = useState(false);
    const [copiedCode, setCopiedCode] = useState(false);

    const seasonalConfig = publicSettings?.features?.seasonalEffects || {};

    useEffect(() => {
        const checkTheme = () => {
            const params = new URLSearchParams(location.search);
            const forceTheme = params.get('theme') || localStorage.getItem('theme_override');

            if (forceTheme) {
                if (forceTheme === 'christmas' || forceTheme === 'xmas') return 'christmas';
                if (forceTheme === 'newyear' || forceTheme === 'new-year') return 'newyear';
                if (forceTheme === 'fireworks') return 'fireworks';
                if (forceTheme === 'off' || forceTheme === 'none') return null;
            }

            if (seasonalConfig.enabled === false) return null;

            const configuredTheme = seasonalConfig.theme || 'auto';
            if (configuredTheme && configuredTheme !== 'auto') {
                return configuredTheme;
            }

            // Auto schedule: Dec 15–26 = Christmas snow, Dec 27–Jan 3 = New Year fireworks
            const today = new Date();
            const month = today.getMonth() + 1;
            const date = today.getDate();

            if (month === 12 && date >= 15 && date <= 26) return 'christmas';
            if ((month === 12 && date >= 27) || (month === 1 && date <= 3)) return 'newyear';

            return null;
        };

        const theme = checkTheme();
        setActiveTheme(theme);

        if (theme) {
            document.documentElement.setAttribute('data-seasonal', theme);
        } else {
            document.documentElement.removeAttribute('data-seasonal');
        }

        return () => {
            document.documentElement.removeAttribute('data-seasonal');
        };
    }, [location.search, seasonalConfig.enabled, seasonalConfig.theme]);

    if (!activeTheme) return null;

    const isChristmas = activeTheme === 'christmas';
    const promoCode = seasonalConfig.promoCode || (isChristmas ? 'XMAS25' : 'NEWYEAR26');

    const handleCopyCode = () => {
        if (!navigator.clipboard) return;
        navigator.clipboard.writeText(promoCode).then(() => {
            setCopiedCode(true);
            window.setTimeout(() => setCopiedCode(false), 1800);
        }).catch(() => {});
    };

    return (
        <div className={`seasonal-effects-wrapper ${activeTheme}-active`}>
            {isChristmas ? (
                <RealisticSnowLayer />
            ) : (
                <NewYearFireworksLayer theme={activeTheme} />
            )}

            {/* Sleek Non-Intrusive Bottom Holiday Toast Pill */}
            {!bannerDismissed && seasonalConfig.promoBanner !== false && (
                <div className={`holiday-toast ${isChristmas ? 'holiday-toast--xmas' : 'holiday-toast--newyear'}`}>
                    <div className="holiday-toast-body">
                        <span className="holiday-toast-eyebrow">
                            {isChristmas
                                ? 'MERRY CHRISTMAS'
                                : activeTheme === 'fireworks'
                                    ? 'CELEBRATION SPECIAL'
                                    : 'HAPPY NEW YEAR'}
                        </span>
                        <span className="holiday-toast-text">
                            {seasonalConfig.bannerText ||
                                (isChristmas
                                    ? 'Cozy highland roasts for the holidays — enjoy 15% off your order.'
                                    : 'Toast to new mornings — free standard delivery on orders above KES 2,500.')}
                        </span>
                    </div>
                    <div className="holiday-toast-actions">
                        <button
                            type="button"
                            className="holiday-code-btn"
                            onClick={handleCopyCode}
                            title="Copy promo code"
                        >
                            <span>{promoCode}</span>
                            {copiedCode ? <FaCheck /> : <FaCopy />}
                        </button>
                        <button
                            type="button"
                            className="holiday-close-btn"
                            onClick={() => setBannerDismissed(true)}
                            aria-label="Dismiss holiday banner"
                        >
                            <FaTimes />
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default SeasonalEffects;
