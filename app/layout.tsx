import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { ThemeScript } from "@minty/shared/theme";
import { SessionExpiredHost } from "@minty/shared/ui";
import "./globals.css";
import { ModuleOffDialog } from "@/components/ModuleOffDialog";
import { ToastProvider } from "@/components/Toast";
import { PublishWatchProvider } from "@/components/PublishWatch";
import { ContactLauncher } from "@/components/ui/ContactLauncher";
import { RetiredDrafts } from "@/components/ui/RetiredDrafts";
import { SidebarProvider } from "@/components/ui/Sidebar";
import { TokenRenewalHost } from "@/components/ui/TokenRenewalHost";
import { UsageTrackerHost } from "@/components/ui/UsageTrackerHost";
import { ProfilePanel } from "@/features/profile";
import { SubscriptionsOverviewCard } from "@/features/subscription";

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
});

export const metadata: Metadata = {
  title: "Payment Request",
  description: "Payment Request",
  // A shared link's preview card: the image is app/opengraph-image.png (and twitter-image.png).
  openGraph: { siteName: "Minty", type: "website" },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

// My Profile is switched off for now (the user, 2026-12-09): with no profile slot the
// sidebar draws the person as plain text and the header's initials go to Select Entity
// (@minty/shared's no-slot path). Set to true to bring both doors back.
const MY_PROFILE_ON = false;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      {/* The theme - Auto (the device), Light or Dark, from the sidebar's button - drawn before the
          first paint so Dark never flashes white (@minty/shared/theme). */}
      <head>
        <ThemeScript />
      </head>
      <body className="m-0 min-w-0 overflow-x-clip antialiased">
        <ToastProvider>
          {/* a bulk publish watched on every page, under the toasts it shows */}
          <PublishWatchProvider>
            {/* The sidebar - menu + My Profile, copied from minty-web (components/ui/Sidebar.tsx):
              the one place the profile and subscription features meet, as in minty-web's
              app/layout.tsx. */}
            <SidebarProvider
              look="classic"
              profile={
                MY_PROFILE_ON ? (
                  <ProfilePanel subscriptions={<SubscriptionsOverviewCard />} />
                ) : undefined
              }
            >
              <div
                id="app-scroll-root"
                className="min-h-dvh min-h-screen w-full min-w-0 max-w-full"
              >
                {children}
              </div>
              {/* The Minty cat at the bottom right (drawn only for someone signed in). */}
              <ContactLauncher />
            </SidebarProvider>
            <ModuleOffDialog />
          </PublishWatchProvider>
        </ToastProvider>
        <SessionExpiredHost />
        <UsageTrackerHost />
        <TokenRenewalHost />
        {/* Auto-saved drafts kept before 2026-12-14 go (no auto-save in Payment Request). */}
        <RetiredDrafts />
      </body>
    </html>
  );
}
