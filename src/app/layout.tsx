import type { Metadata } from "next";
import Script from "next/script";
import "@xterm/xterm/css/xterm.css";
import "./globals.css";
import { ThemeProvider } from "@/components/layout/ThemeProvider";
import { ThemeFamilyProvider } from "@/components/layout/ThemeFamilyProvider";
import { I18nProvider } from "@/components/layout/I18nProvider";
import { AppShell } from "@/components/layout/AppShell";
import { AuthGuard } from "@/components/layout/AuthGuard";
import { AgentInitProvider } from "@/components/layout/AgentInitProvider";
import { ProviderProvider } from "@/hooks/useProviderContext";
import { LastConversationConfigProvider } from "@/hooks/useLastConversationConfig";
import { getAllThemeFamilies, getThemeFamilyMetas } from "@/lib/theme/loader";
import { renderThemeFamilyCSS } from "@/lib/theme/render-css";

export const metadata: Metadata = {
  title: "Zerone",
  description: "A local-first desktop Agent platform",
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
        <Script
          id="theme-mode-init"
          strategy="beforeInteractive"
        >{`(function(){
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
        })();`}</Script>
        <Script
          id="theme-family-init"
          strategy="beforeInteractive"
        >{`(function(){try{var v=${validIds};var f=null;try{if(window.electronAPI&&window.electronAPI.theme){var d=window.electronAPI.theme.get();if(d&&d.themeFamily)f=d.themeFamily}}catch(e){}if(!f)f='default';if(f==='anthropic')f='default';if(v.indexOf(f)<0)f='default';document.documentElement.setAttribute('data-theme-family',f)}catch(e){}})();`}</Script>
        <style id="theme-family-vars" dangerouslySetInnerHTML={{ __html: themeFamilyCSS }} />
      </head>
      <body className="antialiased font-sans">
        <ThemeProvider>
          <ThemeFamilyProvider families={familiesMeta}>
<I18nProvider>
              <ProviderProvider>
                <LastConversationConfigProvider>
                  <AuthGuard>
                    <AgentInitProvider>
                      <AppShell>{children}</AppShell>
                    </AgentInitProvider>
                  </AuthGuard>
                </LastConversationConfigProvider>
              </ProviderProvider>
            </I18nProvider>
          </ThemeFamilyProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
