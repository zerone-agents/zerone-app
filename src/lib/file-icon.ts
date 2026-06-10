import type { IconProps } from "@phosphor-icons/react";
import {
  File,
  FileCode,
  FileZip,
  Folder,
  FolderOpen,
  HardDrives,
  Image,
  Lock,
  Notebook,
  Terminal,
} from "@phosphor-icons/react";
import type { ComponentType } from "react";

type FileIconComponent = ComponentType<IconProps>;

const EXT_ICON_MAP: Record<string, FileIconComponent> = {
  ".ts": FileCode,
  ".tsx": FileCode,
  ".js": FileCode,
  ".jsx": FileCode,
  ".mjs": FileCode,
  ".cjs": FileCode,
  ".py": FileCode,
  ".rb": FileCode,
  ".go": FileCode,
  ".rs": FileCode,
  ".java": FileCode,
  ".kt": FileCode,
  ".swift": FileCode,
  ".c": FileCode,
  ".cpp": FileCode,
  ".h": FileCode,
  ".hpp": FileCode,
  ".html": FileCode,
  ".htm": FileCode,
  ".vue": FileCode,
  ".svelte": FileCode,
  ".css": FileCode,
  ".scss": FileCode,
  ".less": FileCode,
  ".sass": FileCode,
  ".json": FileCode,
  ".yaml": FileCode,
  ".yml": FileCode,
  ".toml": FileCode,
  ".ini": FileCode,
  ".env": FileCode,
  ".conf": FileCode,
  ".xml": FileCode,
  ".csv": FileCode,
  ".tsv": FileCode,
  ".md": Notebook,
  ".mdx": Notebook,
  ".txt": Notebook,
  ".adoc": Notebook,
  ".rst": Notebook,
  ".png": Image,
  ".jpg": Image,
  ".jpeg": Image,
  ".gif": Image,
  ".svg": Image,
  ".webp": Image,
  ".ico": Image,
  ".bmp": Image,
  ".zip": FileZip,
  ".tar": FileZip,
  ".gz": FileZip,
  ".bz2": FileZip,
  ".xz": FileZip,
  ".7z": FileZip,
  ".rar": FileZip,
  ".sh": Terminal,
  ".bash": Terminal,
  ".zsh": Terminal,
  ".fish": Terminal,
  ".bat": Terminal,
  ".cmd": Terminal,
  ".ps1": Terminal,
  ".sql": HardDrives,
  ".db": HardDrives,
  ".sqlite": HardDrives,
};

const NAME_ICON_MAP: Record<string, FileIconComponent> = {
  "package-lock.json": Lock,
  "yarn.lock": Lock,
  "pnpm-lock.yaml": Lock,
  ".lock": Lock,
};

export function getFileIcon(name: string): FileIconComponent {
  const lower = name.toLowerCase();
  for (const [key, icon] of Object.entries(NAME_ICON_MAP)) {
    if (lower === key || lower.endsWith(key)) return icon;
  }
  const dotIndex = lower.lastIndexOf(".");
  if (dotIndex >= 0) {
    const ext = lower.slice(dotIndex);
    if (EXT_ICON_MAP[ext]) return EXT_ICON_MAP[ext];
  }
  return File;
}

export { File, Folder, FolderOpen };
