import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const title = "Abdullah | Portfolio";
const description = "Abdullah Alhalawani - Database & Software Engineer and Backend Developer in Jeddah";
const image = { url: "/og.png", width: 480, height: 250, alt: "Abdullah Alhalawani - abdullh.tech" };

export const metadata = {
  // Link previews need a full image address; this is what "/og.png" is added to.
  metadataBase: new URL("https://abdullh.tech"),
  title,
  description,
  openGraph: { title, description, url: "/", siteName: "abdullh.tech", type: "website", images: [image] },
  twitter: { card: "summary_large_image", title, description, images: [image] },
};

export default function RootLayout({ children }) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
