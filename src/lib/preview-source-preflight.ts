import { PreviewArchiveBudget } from './preview-archive-budget';
import { validatePreviewSource } from './preview-limits';
import { inspectNestedArchive } from './preview-nested-archive';

/** Checks source size and supported archive structures before a renderer sees bytes. */
export async function preflightPreviewSource(fileName: string, data: Buffer): Promise<void> {
  validatePreviewSource(data.length);
  // Do not allow an HLS manifest renamed as media to trigger segment requests.
  if (/\.(?:mp4|mpg|mpeg|mpe|mpv|webm|ogv|mov|m4v|avi|mkv|flv|wmv|3gp|3g2|m2ts|mp3|wav|aif|aiff|aifc|ogg|oga|aac|m4a|flac|opus|weba|amr|mid|midi|caf|au|snd|wma)$/i.test(fileName) &&
      /^\uFEFF?\s*#EXTM3U(?:\s|$)/i.test(data.subarray(0, 256).toString('utf8'))) {
    throw new Error('Networked playlist is not supported');
  }
  await inspectNestedArchive(data, new PreviewArchiveBudget(), 0, fileName);
}
