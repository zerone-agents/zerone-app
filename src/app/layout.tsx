import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/components/layout/ThemeProvider";
import { ThemeFamilyProvider } from "@/components/layout/ThemeFamilyProvider";
import { I18nProvider } from "@/components/layout/I18nProvider";
import { AppShell } from "@/components/layout/AppShell";
import { DependencyGuard } from "@/components/layout/DependencyGuard";
import { getAllThemeFamilies, getThemeFamilyMetas } from "@/lib/theme/loader";
import { renderThemeFamilyCSS } from "@/lib/theme/render-css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Yi-One",
  description: "A desktop GUI for Claude Code",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const families = getAllThemeFamilies();
  const familiesMeta = getThemeFamilyMetas();
  const themeFamilyCSS = renderThemeFamilyCSS(families);
  const validIds = JSON.stringify(families.map((f) => f.id));

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: `(function(){
          try {
            var mode = null;
            try {
              if (window.electronAPI && window.electronAPI.theme) {
                var data = window.electronAPI.theme.get();
                if (data && data.mode) mode = data.mode;
              }
            } catch(e) {}
            if (!mode) mode = 'system';
            var resolved = mode;
            if (mode === 'system') {
              resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
            }
            document.documentElement.classList.add(resolved);
            document.documentElement.classList.remove(resolved === 'dark' ? 'light' : 'dark');
          } catch(e) {}
        })();` }} />
        <script dangerouslySetInnerHTML={{ __html: `(function(){try{var v=${validIds};var f=null;try{if(window.electronAPI&&window.electronAPI.theme){var d=window.electronAPI.theme.get();if(d&&d.themeFamily)f=d.themeFamily}}catch(e){}if(!f)f='default';if(v.indexOf(f)<0)f='default';document.documentElement.setAttribute('data-theme-family',f)}catch(e){}})();` }} />
        <style id="theme-family-vars" dangerouslySetInnerHTML={{ __html: themeFamilyCSS }} />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <ThemeProvider>
          <ThemeFamilyProvider families={familiesMeta}>
            <I18nProvider>
              <DependencyGuard>
            <AppShell>{children}</AppShell>
          </DependencyGuard>
            </I18nProvider>
          </ThemeFamilyProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
