"use client";

import type { HTMLAttributes, ReactNode } from "react";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  Folder,
  FolderOpen,
} from "@/lib/file-icon";
import { Plus } from "@phosphor-icons/react";
import { getFileIcon } from "@/lib/file-icon";
import {
  createElement,
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";

interface FileTreeContextType {
  expandedPaths: Set<string>;
  togglePath: (path: string) => void;
  selectedPath?: string;
  setSelectedPath: (path: string) => void;
  onSelect?: (path: string) => void;
  onAdd?: (path: string) => void;
}

// Default noop for context default value
// oxlint-disable-next-line eslint(no-empty-function)
const noop = () => { };

const FileTreeContext = createContext<FileTreeContextType>({
  // oxlint-disable-next-line eslint-plugin-unicorn(no-new-builtin)
  expandedPaths: new Set(),
  togglePath: noop,
  setSelectedPath: noop,
});

export type FileTreeProps = Omit<HTMLAttributes<HTMLDivElement>, "onSelect"> & {
  expanded?: Set<string>;
  defaultExpanded?: Set<string>;
  selectedPath?: string;
  onSelect?: (path: string) => void;
  onAdd?: (path: string) => void;
  onExpandedChange?: (expanded: Set<string>) => void;
};

export const FileTree = ({
  expanded: controlledExpanded,
  defaultExpanded = new Set(),
  selectedPath: controlledSelectedPath,
  onSelect,
  onAdd,
  onExpandedChange,
  className,
  children,
  ...props
}: FileTreeProps) => {
  const [internalExpanded, setInternalExpanded] = useState(defaultExpanded);
  const expandedPaths = controlledExpanded ?? internalExpanded;
  const [internalSelectedPath, setInternalSelectedPath] = useState<string | undefined>(undefined);
  const selectedPath = controlledSelectedPath ?? internalSelectedPath;

  const togglePath = useCallback(
    (path: string) => {
      const newExpanded = new Set(expandedPaths);
      if (newExpanded.has(path)) {
        newExpanded.delete(path);
      } else {
        newExpanded.add(path);
      }
      setInternalExpanded(newExpanded);
      onExpandedChange?.(newExpanded);
    },
    [expandedPaths, onExpandedChange]
  );

  const handleSelect = useCallback(
    (path: string) => {
      setInternalSelectedPath(path);
      onSelect?.(path);
    },
    [onSelect]
  );

  const setSelectedPath = useCallback(
    (path: string) => {
      setInternalSelectedPath(path);
    },
    []
  );

  const contextValue = useMemo(
    () => ({ expandedPaths, onAdd, onSelect: handleSelect, selectedPath, setSelectedPath, togglePath }),
    [expandedPaths, onAdd, handleSelect, selectedPath, setSelectedPath, togglePath]
  );

  return (
    <FileTreeContext.Provider value={contextValue}>
      <div
        className={cn(
          "rounded-lg border bg-background font-mono text-[13px]",
          className
        )}
        role="tree"
        {...props}
      >
        <div className="p-0.5 flex flex-col gap-0.25">{children}</div>
      </div>
    </FileTreeContext.Provider>
  );
};

interface FileTreeFolderContextType {
  path: string;
  name: string;
  isExpanded: boolean;
}

const FileTreeFolderContext = createContext<FileTreeFolderContextType>({
  isExpanded: false,
  name: "",
  path: "",
});

export type FileTreeFolderProps = HTMLAttributes<HTMLDivElement> & {
  path: string;
  name: string;
  icon?: ReactNode;
};

export const FileTreeFolder = ({
  path,
  name,
  icon,
  className,
  children,
  ...props
}: FileTreeFolderProps) => {
  const { expandedPaths, togglePath, selectedPath, setSelectedPath } =
    useContext(FileTreeContext);
  const isExpanded = expandedPaths.has(path);
  const isSelected = selectedPath === path;

  const handleToggle = useCallback(() => {
    togglePath(path);
    setSelectedPath(path);
  }, [togglePath, path, setSelectedPath]);

  const folderContextValue = useMemo(
    () => ({ isExpanded, name, path }),
    [isExpanded, name, path]
  );

  return (
    <FileTreeFolderContext.Provider value={folderContextValue}>
      <Collapsible onOpenChange={handleToggle} open={isExpanded}>
        <div
          className={cn("", className)}
          role="treeitem"
          aria-selected={isSelected}
          {...props}
        >
          <CollapsibleTrigger asChild>
            <div
              className={cn(
                "flex w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted/50 min-w-0",
                isSelected && "bg-muted"
              )}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleToggle();
                }
              }}
            >
              <span className="shrink-0 rounded p-0">
                {icon ?? (isExpanded ? (
                  <FolderOpen size={16} className="text-foreground/60" weight="duotone" />
                ) : (
                  <Folder size={16} className="text-foreground/60" weight="duotone" />
                ))}
              </span>
              <FileTreeName title={name} className="flex-1">{name}</FileTreeName>
            </div>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className="ml-2 p-0 pt-0.25 flex flex-col gap-0.25">{children}</div>
          </CollapsibleContent>
        </div>
      </Collapsible>
    </FileTreeFolderContext.Provider>
  );
};

interface FileTreeFileContextType {
  path: string;
  name: string;
}

const FileTreeFileContext = createContext<FileTreeFileContextType>({
  name: "",
  path: "",
});

export type FileTreeFileProps = HTMLAttributes<HTMLDivElement> & {
  path: string;
  name: string;
  icon?: ReactNode;
};

export const FileTreeFile = ({
  path,
  name,
  icon,
  className,
  children,
  ...props
}: FileTreeFileProps) => {
  const { selectedPath, onSelect, onAdd } = useContext(FileTreeContext);
  const isSelected = selectedPath === path;
  const [isNameTruncated, setIsNameTruncated] = useState(false);

  const handleClick = useCallback(() => {
    onSelect?.(path);
  }, [onSelect, path]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        onSelect?.(path);
      }
    },
    [onSelect, path]
  );

  const handleAdd = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onAdd?.(path);
    },
    [onAdd, path]
  );

  const fileContextValue = useMemo(() => ({ name, path }), [name, path]);

  const renderFileIcon = useCallback(
    (props: { size?: number; className?: string }) => {
      const IconComp = getFileIcon(name);
      return createElement(IconComp, props);
    },
    [name],
  );

  const fileRow = (
    <div
        className={cn(
          "group/file flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-muted/50 min-w-0",
          isSelected && "bg-muted",
          className
        )}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        role="treeitem"
        aria-selected={isSelected}
        tabIndex={0}
        {...props}
      >
        {children ?? (
          <>
            <FileTreeIcon>
              {icon ?? renderFileIcon({ size: 16, className: "text-muted-foreground" })}
            </FileTreeIcon>
            <FileTreeName
              title={name}
              className="flex-1"
              onTruncationChange={setIsNameTruncated}
            >
              {name}
            </FileTreeName>
            {onAdd && (
              <button
                type="button"
                className="flex size-5 shrink-0 items-center justify-center rounded opacity-0 w-0 overflow-hidden transition-[width,opacity] hover:bg-muted group-hover/file:w-5 group-hover/file:opacity-100 cursor-pointer"
                onClick={handleAdd}
                title="Add to chat"
              >
                <Plus size={12} className="text-muted-foreground" />
              </button>
            )}
          </>
        )}
    </div>
  );

  return (
    <FileTreeFileContext.Provider value={fileContextValue}>
      {children ? fileRow : (
        <Tooltip>
          <TooltipTrigger asChild>{fileRow}</TooltipTrigger>
          {isNameTruncated && (
            <TooltipContent side="left" className="max-w-xs">
              {name}
            </TooltipContent>
          )}
        </Tooltip>
      )}
    </FileTreeFileContext.Provider>
  );
};

export type FileTreeIconProps = HTMLAttributes<HTMLSpanElement>;

export const FileTreeIcon = ({
  className,
  children,
  ...props
}: FileTreeIconProps) => (
  <span className={cn("shrink-0", className)} {...props}>
    {children}
  </span>
);

export type FileTreeNameProps = HTMLAttributes<HTMLSpanElement> & {
  title?: string;
  onTruncationChange?: (isTruncated: boolean) => void;
};

export const FileTreeName = ({
  className,
  children,
  title: titleProp,
  onTruncationChange,
  ...props
}: FileTreeNameProps) => {
  const ref = useRef<HTMLSpanElement>(null);
  const [isTruncated, setIsTruncated] = useState(false);

  const handleMouseEnter = () => {
    if (ref.current) {
      const truncated = ref.current.scrollWidth > ref.current.clientWidth;
      setIsTruncated(truncated);
      onTruncationChange?.(truncated);
    }
  };

  const handleMouseLeave = () => {
    setIsTruncated(false);
    onTruncationChange?.(false);
  };

  const title = titleProp ?? (typeof children === "string" ? children : undefined);

  const content = (
    <span
      ref={ref}
      className={cn("whitespace-nowrap truncate min-w-0", className)}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      {...props}
    >
      {children}
    </span>
  );

  if (!onTruncationChange && isTruncated && title) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{content}</TooltipTrigger>
        <TooltipContent side="left" className="max-w-xs">
          {title}
        </TooltipContent>
      </Tooltip>
    );
  }

  return content;
};

export type FileTreeActionsProps = HTMLAttributes<HTMLDivElement>;

const stopPropagation = (e: React.SyntheticEvent) => e.stopPropagation();

export const FileTreeActions = ({
  className,
  children,
  ...props
}: FileTreeActionsProps) => (
  // biome-ignore lint/a11y/noNoninteractiveElementInteractions: stopPropagation required for nested interactions
  // biome-ignore lint/a11y/useSemanticElements: fieldset doesn't fit this UI pattern
  <div
    className={cn("ml-auto flex items-center gap-1", className)}
    onClick={stopPropagation}
    onKeyDown={stopPropagation}
    role="group"
    {...props}
  >
    {children}
  </div>
);
