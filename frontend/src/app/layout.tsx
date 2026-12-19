import type { Metadata } from "next";
import { Montserrat } from "next/font/google";
import localFont from "next/font/local";
import { Analytics } from "@/components/Analytics";
import { ErrorReporter } from "@/components/ErrorReporter";
import { Footer } from "@/components/Footer";
import { WhatsAppButton } from "@/components/WhatsAppButton";
import { Header } from "@/components/Header";
import { APP_STORE_ID } from "@/lib/apps";
import { SITE_OPEN_GRAPH, SITE_URL } from "@/lib/site";
import { Providers } from "./providers";
import "./globals.css";

// The app's pair (mobile/src/theme.ts): Montserrat for what is used, Playfair Display for what is
// read as a name. Montserrat from Google with the Kazakh letters (cyrillic-ext) and ₸ (latin-ext).
const montserrat = Montserrat({
  variable: "--font-montserrat",
  subsets: ["latin", "latin-ext", "cyrillic", "cyrillic-ext"],
});

// Playfair from our own files: Google serves it without cyrillic-ext, so Ә Ғ Қ Ң Ө Ү Һ would fall
// back to another font. These are the official @expo-google-fonts/playfair-display files (the
// app's), unchanged, as WOFF2 (SIL OFL, src/fonts/playfair-display/OFL.txt). Playfair has no ₸:
// no automatic fallback here, so the sign comes from Montserrat, next in --font-serif.
const playfair = localFont({
  variable: "--font-playfair",
  src: [
    { path: "../fonts/playfair-display/PlayfairDisplay-500Medium.woff2", weight: "500" },
    { path: "../fonts/playfair-display/PlayfairDisplay-600SemiBold.woff2", weight: "600" },
    { path: "../fonts/playfair-display/PlayfairDisplay-700Bold.woff2", weight: "700" },
  ],
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: "Kyko — парфюмерия и косметика", template: "%s — Kyko" },
  description: "Оригинальная парфюмерия и косметика в розницу и оптом.",
  openGraph: SITE_OPEN_GRAPH,
  // Safari on an iPhone shows the App Store banner on top («Открыть» once the app is installed).
  itunes: { appId: APP_STORE_ID },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ru" className={`${montserrat.variable} ${playfair.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col font-sans">
        <ErrorReporter />
        <Analytics />
        <Providers>
          <Header />
          <main className="flex-1">{children}</main>
          <Footer />
          <WhatsAppButton />
        </Providers>
      </body>
    </html>
  );
}
