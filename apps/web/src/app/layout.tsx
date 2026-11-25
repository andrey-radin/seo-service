import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SEO-центр «SEO-center»",
  description: "Платформа SEO/GEO/AEO-аудита и мониторинга",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru">
      <body>{children}</body>
    </html>
  );
}
