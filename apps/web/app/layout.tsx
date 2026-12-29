import type { Metadata } from "next";
import "./globals.css";
import { Toaster } from "@/components/ui/toast";

export const metadata: Metadata = {
  title: "SettleFreight",
  description: "Fleet settlement and freight visibility operating system"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        {children}
        {/* Mounted here (not in AuthGate) so toasts reach every route, including
            the public /accept-invite page that renders no AuthGate. */}
        <Toaster />
      </body>
    </html>
  );
}
