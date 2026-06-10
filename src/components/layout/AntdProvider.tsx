'use client';

import { App, ConfigProvider } from 'antd';

if (typeof window !== 'undefined') {
  ConfigProvider.config({
    holderRender: (node) => node,
  });
}

export function AntdProvider({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider
      theme={{
        cssVar: { prefix: 'ant' },
        token: {
          colorBgContainer: 'transparent',
          colorText: 'var(--foreground)',
          colorTextSecondary: 'var(--muted-foreground)',
          colorPrimary: 'var(--primary)',
          colorBorder: 'var(--border)',
          borderRadius: 6,
        },
      }}
      warning={{ strict: false }}
    >
      <App>{children}</App>
    </ConfigProvider>
  );
}
