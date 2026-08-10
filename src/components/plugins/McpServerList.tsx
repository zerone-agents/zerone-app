'use client';

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Trash, PencilSimple, HardDrives, WifiHigh, Globe } from "@/components/ui/icon";
import { Switch } from '@/components/ui/switch';
import { useTranslation } from '@/hooks/useTranslation';
import type { MCPServer } from '@/types';

interface McpServerListProps {
  servers: Record<string, MCPServer>;
  onEdit: (name: string, server: MCPServer) => void;
  onDelete: (name: string) => void;
  onToggleEnabled?: (name: string, enabled: boolean) => void;
}

function getServerTypeInfo(server: MCPServer) {
  const type = server.type || server.transport || 'stdio';
  switch (type) {
    case 'sse':
      return { label: 'SSE', icon: WifiHigh, color: 'text-primary' };
    case 'http':
    case 'streamable_http':
    case 'streamable-http':
      return { label: 'HTTP', icon: Globe, color: 'text-status-success-foreground' };
    default:
      return { label: 'stdio', icon: HardDrives, color: 'text-muted-foreground' };
  }
}

export function McpServerList({ servers, onEdit, onDelete, onToggleEnabled }: McpServerListProps) {
  const { t } = useTranslation();
  const entries = Object.entries(servers);

  if (entries.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <HardDrives size={40} className="mb-3 opacity-50" />
        <p className="text-sm">{t('mcp.noServers')}</p>
        <p className="text-xs mt-1">
          {t('mcp.noServersDesc')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {entries.map(([name, server]) => {
        const typeInfo = getServerTypeInfo(server);
        const isDisabled = server.enabled === false;

        return (
          <Card key={name} className={`gap-3 py-3 ${isDisabled ? 'opacity-50' : ''}`}>
            <CardHeader className="flex flex-row items-start justify-between space-y-0 pb-2 px-4">
              <div className="flex-1 min-w-0 mr-3">
                <div className="flex items-center gap-2 mb-1">
                  {onToggleEnabled && (
                    <Switch
                      size="sm"
                      checked={!isDisabled}
                      onCheckedChange={(checked) => onToggleEnabled(name, checked)}
                    />
                  )}
                  <typeInfo.icon size={16} className={`shrink-0 ${typeInfo.color}`} />
                  <CardTitle className="text-sm font-medium">{name}</CardTitle>
                  <Badge variant="outline" className="text-xs shrink-0">
                    {typeInfo.label}
                  </Badge>
                </div>
                <CardDescription className="text-xs mt-1 font-mono">
                  {server.url
                    ? server.url
                    : `${server.command} ${server.args?.join(' ') || ''}`}
                </CardDescription>
              </div>
              <div className="flex gap-1 shrink-0">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  onClick={() => onEdit(name, server)}
                >
                  <PencilSimple size={14} />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-destructive hover:text-destructive"
                  onClick={() => onDelete(name)}
                >
                  <Trash size={14} />
                </Button>
              </div>
            </CardHeader>
            {(server.env && Object.keys(server.env).length > 0) ||
            (server.args && server.args.length > 0) ? (
              <CardContent className="pt-0 px-4">
                {server.args && server.args.length > 0 && (
                  <div className="mb-2">
                    <p className="text-xs text-muted-foreground mb-1">{t('mcp.arguments')}</p>
                    <div className="flex gap-1 flex-wrap">
                      {server.args.map((arg, i) => (
                        <Badge key={i} variant="outline" className="text-xs font-mono">
                          {arg}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
                {server.env && Object.keys(server.env).length > 0 && (
                  <div>
                    <p className="text-xs text-muted-foreground mb-1">{t('mcp.environment')}</p>
                    <div className="flex gap-1 flex-wrap">
                      {Object.keys(server.env).map((key) => (
                        <Badge key={key} variant="outline" className="text-xs font-mono">
                          {key}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            ) : null}
          </Card>
        );
      })}
    </div>
  );
}
