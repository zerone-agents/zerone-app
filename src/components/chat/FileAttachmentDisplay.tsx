'use client';

import type { FileAttachment } from '@/types';
import { isImageFile } from '@/types';
import { FileCard } from './FileCard';
import { Image } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { readSecureSessionAttachment } from '@/lib/secure-attachment-url';
import { attachmentImageGridClass, decodeEmbeddedAttachmentImage, partitionAttachmentImages, safeAttachmentImage } from '@/lib/preview-attachment-image';

const TEST_UNIFIED_PREVIEW = process.env.NEXT_PUBLIC_TEST_UNIFIED_PREVIEW === '1';

interface FileAttachmentDisplayProps {
  files: FileAttachment[];
  sessionId?: string;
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

export function FileAttachmentDisplay({ files, sessionId }: FileAttachmentDisplayProps) {
  const identity = TEST_UNIFIED_PREVIEW ? JSON.stringify([sessionId, files.map(file => [file.id, file.name, file.size, file.filePath, file.type, file.data])]) : '';
  // Keep the asynchronous image effect stable across equivalent parent renders.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableFiles = useMemo(() => files, [identity]);
  if (TEST_UNIFIED_PREVIEW) return <SecureAttachmentDisplay key={identity} files={stableFiles} sessionId={sessionId} />;
  const imageFiles = files.filter((f) => isImageFile(f.type) && fileUrl(f));
  const otherFiles = files.filter((f) => !isImageFile(f.type) || !fileUrl(f));

  if (files.length === 0) return null;

  const imageGridCols = attachmentImageGridClass(imageFiles.length);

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
                height={128}
                width="100%"
                style={{ borderRadius: 8, cursor: 'pointer', objectFit: 'cover' }}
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

function SecureAttachmentDisplay({ files, sessionId }: FileAttachmentDisplayProps) {
  const [urls, setUrls] = useState<Record<number, string>>({});
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const created: string[] = [];
    void Promise.all(files.map(async (file, index) => {
      if (!isImageFile(file.type)) return;
      try {
        let bytes: Uint8Array<ArrayBuffer>;
        if (file.filePath && sessionId) {
          const image = await readSecureSessionAttachment(sessionId, file.filePath, () => active, 10 * 1024 * 1024, controller.signal);
          if (!image || !active) return;
          bytes = new Uint8Array(await image.arrayBuffer());
        } else if (!file.filePath && file.data && file.data.length <= Math.ceil(10 * 1024 * 1024 / 3) * 4) {
          const embedded = decodeEmbeddedAttachmentImage(file.data, file.type);
          if (!embedded) return;
          bytes = embedded.bytes;
        } else return;
        const image = safeAttachmentImage(bytes, file.type);
        if (!image || !active) return;
        const url = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
        created.push(url);
        setUrls(previous => ({ ...previous, [index]: url }));
      } catch { /* Unavailable attachments remain visible as file cards. */ }
    }));
    return () => { active = false; controller.abort(); created.forEach(url => URL.revokeObjectURL(url)); };
  }, [files, sessionId]);
  if (!files.length) return null;
  const { images, cards } = partitionAttachmentImages(files, urls);
  return (
    <div className="space-y-2 mb-2">
      {images.length > 0 && <Image.PreviewGroup><div className={`grid gap-2 ${attachmentImageGridClass(images.length)}`}>
        {images.map(({ file, index }) => <Image key={index} src={urls[index]} alt={file.name} height={128} width="100%" style={{ borderRadius: 8, cursor: 'pointer', objectFit: 'cover' }} />)}
      </div></Image.PreviewGroup>}
      {cards.length > 0 && <div className="space-y-1.5">{cards.map(({ file, index }) => <FileCard key={index} name={file.name} size={file.size} />)}</div>}
    </div>
  );
}
