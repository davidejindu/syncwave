import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SyncWave",
  description: "YouTube to Spotify playlist migration",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
