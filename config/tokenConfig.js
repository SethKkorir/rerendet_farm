// config/tokenConfig.js - SINGLE SOURCE OF TRUTH FOR TOKEN DURATIONS

export const REFRESH_TOKEN_EXPIRY_SECONDS = 604800; // 7 days in seconds
export const REFRESH_TOKEN_EXPIRY_JWT = '7d';
export const ACCESS_TOKEN_EXPIRY_JWT = '15m';
export const PRE_AUTH_TOKEN_EXPIRY_JWT = '5m';
export const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
