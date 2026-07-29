"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Plus, List, Code, SpinnerGap } from "@/components/ui/icon";
import { Label } from "@/components/ui/label";
import { useTheme } from "@/components/layout/ThemeProvider";
import { EditView } from "@/components/layout/panels/EditView";
import { McpServerList } from "@/components/plugins/McpServerList";
import { McpServerEditor } from "@/components/plugins/McpServerEditor";
import { parseMcpServerMap } from '@/lib/mcp-server-map';
import { useTranslation } from "@/hooks/useTranslation";
import type { TranslationKey } from "@/i18n";
import type { MCPServer } from "@/types";

type MCPServerWithSource = MCPServer & { _source?: string };

export function McpManager() {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const [servers, setServers] = useState<Record<string, MCPServerWithSource>>({});
  const [loading, setLoading] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | undefined>();
  const [editingServer, setEditingServer] = useState<MCPServer | undefined>();
  const [tab, setTab] = useState<"list" | "json">("list");
  const [error, setError] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);

  // ── JSON editing state ──
  const settingsServerJson = useMemo(() => JSON.stringify(
    Object.fromEntries(
      Object.entries(servers)
        .filter(([, v]) => v._source !== 'project')
        .map(([k, v]) => {
          const { _source: _unused, ...rest } = v; // eslint-disable-line @typescript-eslint/no-unused-vars
          return [k, rest];
        })
    ),
    null,
    2,
  ), [servers]);

  const [jsonText, setJsonText] = useState(settingsServerJson);
  const jsonDirty = jsonText !== settingsServerJson;

  useEffect(() => {
    setJsonText(settingsServerJson);
  // sync when tab switches to JSON (user cancelled server edits from list tab and now viewing JSON)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, servers]);

  function handleJsonFormat() {
    try {
      const parsed = JSON.parse(jsonText);
      setJsonText(JSON.stringify(parsed, null, 2));
      setJsonError(null);
    } catch (e) {
      setJsonError(e instanceof Error ? e.message : 'Invalid JSON');
    }
  }

  function handleJsonEditorSave() {
    try {
      const parsed = parseMcpServerMap(jsonText);
      setJsonError(null);
      handleJsonSave(parsed);
    } catch (e) {
      setJsonError(
        e instanceof Error && e.message.includes('map server names')
          ? t('mcp.serverMapRequired')
          : e instanceof Error ? e.message : 'Invalid JSON',
      );
    }
  }
  const fetchServers = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch("/api/plugins/mcp");
      const data = await res.json();
      if (data.mcpServers) {
        setServers(data.mcpServers);
      } else if (data.error) {
        setError(data.error);
      }
    } catch (err) {
      console.error("Failed to fetch MCP servers:", err);
      setError("Failed to connect to API");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchServers();
  }, [fetchServers]);

  function handleEdit(name: string, server: MCPServer) {
    setEditingName(name);
    setEditingServer(server);
    setEditorOpen(true);
  }

  function handleAdd() {
    setEditingName(undefined);
    setEditingServer(undefined);
    setEditorOpen(true);
  }

  const handlePersistentToggle = useCallback(async (name: string, enabled: boolean) => {
    const updated = { ...servers };
    updated[name] = { ...updated[name], enabled };
    setServers(updated);
    try {
      const res = await fetch('/api/plugins/mcp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mcpServers: updated }),
      });
      if (!res.ok) {
        throw new Error(`Server returned ${res.status}`);
      }
    } catch (err) {
      console.error('Failed to toggle MCP server:', err);
      // Revert on failure
      fetchServers();
    }
  }, [servers, fetchServers]);

  async function handleDelete(name: string) {
    try {
      const res = await fetch(`/api/plugins/mcp/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setServers((prev) => {
          const updated = { ...prev };
          delete updated[name];
          return updated;
        });
      } else {
        const data = await res.json();
        console.error("Failed to delete MCP server:", data.error);
      }
    } catch (err) {
      console.error("Failed to delete MCP server:", err);
    }
  }

  async function handleSave(name: string, server: MCPServer) {
    if (editingName && editingName !== name) {
      // Rename: preserve _source from the original entry
      const original = servers[editingName];
      const updated = { ...servers };
      delete updated[editingName];
      updated[name] = original?._source ? { ...server, _source: original._source } : server;
      try {
        await fetch("/api/plugins/mcp", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mcpServers: updated }),
        });
        setServers(updated);
      } catch (err) {
        console.error("Failed to save MCP server:", err);
      }
    } else if (editingName) {
      // Edit in-place: preserve _source
      const original = servers[editingName];
      const serverWithSource = original?._source ? { ...server, _source: original._source } : server;
      const updated = { ...servers, [name]: serverWithSource };
      try {
        await fetch("/api/plugins/mcp", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mcpServers: updated }),
        });
        setServers(updated);
      } catch (err) {
        console.error("Failed to save MCP server:", err);
      }
    } else {
      try {
        const res = await fetch("/api/plugins/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, server }),
        });
        if (res.ok) {
          setServers((prev) => ({ ...prev, [name]: server }));
        } else {
          const data = await res.json();
          console.error("Failed to add MCP server:", data.error);
        }
      } catch (err) {
        console.error("Failed to add MCP server:", err);
      }
    }
  }

  async function handleJsonSave(parsed: Record<string, MCPServer>) {
    try {
      const settingsServers: Record<string, MCPServerWithSource> = {};
      for (const [name, server] of Object.entries(parsed)) {
        settingsServers[name] = { ...server, _source: 'settings.json' };
      }
      await fetch("/api/plugins/mcp", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mcpServers: settingsServers }),
      });
      setServers(settingsServers);
    } catch (err) {
      console.error("Failed to save MCP config:", err);
    }
  }

  const serverCount = Object.keys(servers).length;

  return (
    <div className="h-full overflow-auto">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-semibold">{t('extensions.mcpServers')}</h3>
            {serverCount > 0 && (
              <span className="text-sm text-muted-foreground">
                ({serverCount})
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground mt-0.5">
            {t('mcp.managerDesc' as TranslationKey)}
          </p>
        </div>
        <Button size="sm" className="gap-1" onClick={handleAdd}>
          <Plus size={14} />
          {t('mcp.addServer')}
        </Button>
      </div>

      {error && (
        <div className="rounded-md bg-destructive/10 p-3 mb-4">
          <p className="text-sm text-destructive">{error}</p>
        </div>
      )}

      <Tabs value={tab} onValueChange={(v) => setTab(v as "list" | "json")}>
        <TabsList>
          <TabsTrigger value="list" className="gap-1.5">
            <List size={14} />
            {t('mcp.listTab')}
          </TabsTrigger>
          <TabsTrigger value="json" className="gap-1.5">
            <Code size={14} />
            {t('mcp.jsonTab')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="list" className="mt-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-muted-foreground">
              <SpinnerGap size={16} className="animate-spin" />
              <p className="text-sm">{t('mcp.loadingServers')}</p>
            </div>
          ) : (
            <McpServerList
              servers={servers}
              onEdit={handleEdit}
              onDelete={handleDelete}
              onToggleEnabled={handlePersistentToggle}
            />
          )}
        </TabsContent>

        <TabsContent value="json" className="mt-4">
          {Object.values(servers).some(s => s._source === 'project') && (
            <p className="text-xs text-muted-foreground mb-2">
              Servers from .zerone/mcp.json are read-only. Use the list tab to toggle them.
            </p>
          )}
          <div className="flex items-center gap-1.5 mb-2">
            <Label>{t('mcp.serverConfig')}</Label>
            {jsonDirty && <span className="h-1.5 w-1.5 rounded-full bg-status-warning" />}
          </div>
          <div className="border rounded-md overflow-hidden">
            <EditView
              content={jsonText}
              language="json"
              isDark={resolvedTheme === "dark"}
              onChange={setJsonText}
              onSave={handleJsonEditorSave}
            />
          </div>
          {jsonError && <p className="text-xs text-destructive mt-1.5">{jsonError}</p>}
          <div className="flex gap-2 mt-2">
            <Button size="sm" onClick={handleJsonEditorSave} disabled={!jsonDirty}>
              {t('common.save')}
            </Button>
            <Button size="sm" variant="outline" onClick={handleJsonFormat}>
              Format
            </Button>
          </div>
        </TabsContent>
      </Tabs>

      <McpServerEditor
        open={editorOpen}
        onOpenChange={setEditorOpen}
        name={editingName}
        server={editingServer}
        onSave={handleSave}
      />
    </div>
  );
}
