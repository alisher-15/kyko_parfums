/** The shop's app in the stores. The App Store link has no country, so Apple opens the
 *  visitor's own storefront. Google Play: none yet (the closed test comes first). */
export const APP_STORE_ID = "6843813559";
export const APP_STORE_URL = `https://apps.apple.com/app/id${APP_STORE_ID}`;

/** The link to share instead of the App Store's own: Apple's link preview is the icon cut to a
 *  corner in WhatsApp, while /app shows our own picture (public/og-app.png) and sends an iPhone
 *  on to the App Store. */
export const APP_SHARE_PATH = "/app";
