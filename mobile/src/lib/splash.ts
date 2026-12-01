import * as SplashScreen from "expo-splash-screen";

/**
 * The Kyko splash stays until the home screen has its banners, so the shop opens whole instead
 * of blank blocks filling in: at least `MIN_MS` (the logo is seen, not flashed), at most `MAX_MS`
 * (a slow network doesn't keep the shop shut; the blocks then fill in as they come), and it fades
 * out. The session must be read first in any case (`Navigation` waits for it).
 */
const MIN_MS = 800;
const MAX_MS = 2500;

const started = Date.now();
let sessionReady = false;
let contentReady = false;
let hidden = false;

void SplashScreen.preventAutoHideAsync();
SplashScreen.setOptions({ duration: 300, fade: true });
setTimeout(() => {
  contentReady = true;
  maybeHide();
}, MAX_MS);

function maybeHide() {
  if (hidden || !sessionReady || !contentReady) return;
  hidden = true;
  setTimeout(() => SplashScreen.hide(), Math.max(0, MIN_MS - (Date.now() - started)));
}

/** The session is read: the screens can draw. */
export function splashSessionReady(): void {
  sessionReady = true;
  maybeHide();
}

/** The first screen has what it shows first (the home screen: its banners; any other: at once). */
export function splashContentReady(): void {
  contentReady = true;
  maybeHide();
}
