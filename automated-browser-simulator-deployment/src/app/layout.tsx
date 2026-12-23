import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Skydive — Computer Use Agent",
  description: "An autonomous computer-use agent powered by DeepSeek. Tell your computer what to do.",
};

export const viewport: Viewport = {
  themeColor: "#000000",
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="bg-black text-[#f5f5f7] antialiased">{children}</body>
    </html>
  );
}
