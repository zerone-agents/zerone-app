'use client';

import type { FileAttachment } from '@/types';
import { isImageFile } from '@/types';
import { FileCard } from './FileCard';
import { Image } from '@lobehub/ui';

interface FileAttachmentDisplayProps {
  files: FileAttachment[];
}

function fileUrl(f: FileAttachment): string {
  if (f.filePath) {
    const allowedDirs = ['.zerone-uploads', '.zerone-media', '.zerone-images'];
    if (allowedDirs.some(dir => f.filePath!.includes(dir))) {
      return `/api/uploads?path=${encodeURIComponent(f.filePath)}`;
    }
    return `/api/files/raw?path=${encodeURIComponent(f.filePath)}`;
  }
  if (f.data) return `data:${f.type};base64,${f.data}`;
  return '';
}

export function FileAttachmentDisplay({ files }: FileAttachmentDisplayProps) {
  const imageFiles = files.filter((f) => isImageFile(f.type) && fileUrl(f));
  const otherFiles = files.filter((f) => !isImageFile(f.type) || !fileUrl(f));

  if (files.length === 0) return null;

  const imageGridCols =
    imageFiles.length === 1
      ? 'grid-cols-1 max-w-xs'
      : imageFiles.length === 2
        ? 'grid-cols-2 max-w-sm'
        : 'grid-cols-3 max-w-md';

  return (
    <div className="space-y-2 mb-2">
      {imageFiles.length > 0 && (
        <Image.PreviewGroup
          preview={{}}
        >
          <div className={`grid gap-2 ${imageGridCols}`}>
            {imageFiles.map((file) => (
              <Image
                key={file.id}
                src={fileUrl(file)}
                alt={file.name}
                maxHeight={128}
                objectFit="cover"
                variant="borderless"
                style={{ borderRadius: 8, width: '100%', cursor: 'pointer' }}
              />
            ))}
          </div>
        </Image.PreviewGroup>
      )}

      {otherFiles.length > 0 && (
        <div className="space-y-1.5">
          {otherFiles.map((file) => (
            <FileCard key={file.id} name={file.name} size={file.size} />
          ))}
        </div>
      )}
    </div>
  );
}
