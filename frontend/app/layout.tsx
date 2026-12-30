
import type { Metadata } from "next";
import "./globals.css";
import "./auth.css";
import "./dashboard.css";
import "./admin/admin-workspace.css";
import { AuthProvider } from "@/components/AuthProvider";

export const metadata: Metadata = {
  title: "KizzPay — Your Digital World, One Place",
  description:
    "Explore digital services, connectivity, gift cards and everyday payments with KizzPay.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
