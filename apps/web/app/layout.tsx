import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "ViralLens — Your documents, understood",
  description: "Private, local document answers with sources you can inspect.",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
