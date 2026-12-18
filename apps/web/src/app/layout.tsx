import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { headers } from "next/headers";
import Script from "next/script";
import { FeedbackProvider } from "@/components/ui/feedback";
import "./globals.css";

const inter = Inter({ subsets: ["latin", "cyrillic"], variable: "--font-sans" });

/**
 * Ставит тему до первой отрисовки: сохранённый выбор или системная.
 * Ключ общий с ThemeToggle (components/theme-toggle.tsx).
 */
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("seo-theme");if(t!=="light"&&t!=="dark"){t="light";}document.documentElement.dataset.theme=t;}catch(e){}})();`;

export const metadata: Metadata = {
  title: "SEO-центр «SEO-center»",
  description: "Платформа SEO/GEO/AEO-аудита и мониторинга",
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="ru" className={inter.variable} suppressHydrationWarning>
      <body>
        <FeedbackProvider>{children}</FeedbackProvider>
        <Script
          id="theme-init"
          nonce={nonce}
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }}
        />
      </body>
    </html>
  );
}
