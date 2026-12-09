/**
 * `studioEnv` shim for the studio code ported into the hirext-meet Next app.
 * Values come from NEXT_PUBLIC_* so they are inlined at build time.
 */
const apiBase = (process.env.NEXT_PUBLIC_STUDIO_API_URL || 'https://studio-api.hirext.in').replace(/\/$/, '');
const studioEnv = {
  VITE_AGUI_URL: apiBase,
  VITE_REPORT_CARD_SERVICE_URL: `${apiBase}/rcs`,
  VITE_HIREXT_APP_URL: process.env.NEXT_PUBLIC_HIREXT_APP_URL || 'https://hirext.in',
  VITE_EXCALIDRAW_ASSET_PATH: '/excalidraw-assets/',
};
export default studioEnv;
