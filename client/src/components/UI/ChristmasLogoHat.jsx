import React from 'react';

/**
 * Plush luxury Santa hat SVG rendered atop brand logos when Christmas seasonal mode is active.
 * Visibility is controlled via `[data-seasonal='christmas'] .xmas-logo-hat` in SeasonalEffects.css.
 */
const ChristmasLogoHat = ({ variant = 'navbar' }) => (
  <svg
    className={`xmas-logo-hat ${variant ? `xmas-logo-hat--${variant}` : ''}`}
    viewBox="0 0 96 76"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id={`xmas-hat-velvet-${variant}`} x1="18" y1="8" x2="72" y2="58" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#E11D48" />
        <stop offset="48%" stopColor="#B91C1C" />
        <stop offset="100%" stopColor="#7F1D1D" />
      </linearGradient>
      <linearGradient id={`xmas-hat-fold-${variant}`} x1="50" y1="14" x2="80" y2="42" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#991B1B" />
        <stop offset="100%" stopColor="#DC2626" />
      </linearGradient>
      <linearGradient id={`xmas-hat-fur-${variant}`} x1="10" y1="46" x2="66" y2="66" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="70%" stopColor="#F8FAFC" />
        <stop offset="100%" stopColor="#E2E8F0" />
      </linearGradient>
    </defs>

    {/* Draped tip */}
    <path
      d="M52 14 C68 12 80 20 83 36 C75 34 69 36 65 40 C64 31 60 22 52 14 Z"
      fill={`url(#xmas-hat-fold-${variant})`}
    />

    {/* Main plush velvet body */}
    <path
      d="M14 52 C17 26 33 10 53 13 C64 15 69 26 66 52 Z"
      fill={`url(#xmas-hat-velvet-${variant})`}
    />

    {/* Soft specular highlight along left curve */}
    <path
      d="M23 44 C26 27 37 17 50 18"
      stroke="rgba(255, 255, 255, 0.34)"
      strokeWidth="3.5"
      strokeLinecap="round"
    />

    {/* Subtle gold piping along cuff */}
    <path
      d="M13 51 Q40 46 67 51"
      stroke="#D4AF37"
      strokeWidth="2"
      strokeLinecap="round"
      opacity="0.85"
    />

    {/* Fluffy pom-pom with subtle shading */}
    <circle cx="83" cy="39" r="8.5" fill="#F1F5F9" />
    <circle cx="82" cy="37.5" r="7.2" fill="#FFFFFF" />
    <circle cx="79.5" cy="35" r="2.6" fill="#FFFFFF" />

    {/* Sculpted fluffy fur cuff */}
    <path
      d="M10 54 C10 49 15 46 21 47 C26 44 35 44 41 46 C47 44 56 44 61 47 C67 46 71 49 71 54 C71 60 66 64 59 63 C52 65 29 65 22 63 C14 64 10 60 10 54 Z"
      fill={`url(#xmas-hat-fur-${variant})`}
    />
  </svg>
);

export default ChristmasLogoHat;
