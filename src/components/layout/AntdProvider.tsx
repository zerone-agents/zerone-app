'use client';

import { ConfigProvider } from 'antd';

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
    >
      {children}
    </ConfigProvider>
  );
}
