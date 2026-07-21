'use client';

import { useMemo, useState } from 'react';
import type { Pluggable } from 'unified';
import { MessageResponse } from '@/components/ai-elements/message';

const FADE_DURATION_MS = 280;
const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li']);
const SKIP_TAGS = new Set(['pre', 'code', 'table', 'svg']);

type HastNode = {
  type: string;
  tagName?: string;
  value?: string;
  children?: HastNode[];
  properties?: Record<string, unknown>;
};

interface AnimationState {
  births: number[];
  initialized: boolean;
}

function now(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

function createResumeAnimationPlugin(state: AnimationState): Pluggable {
  return () => (tree: unknown) => {
    let characterIndex = 0;
    const renderTime = now();

    const wrapText = (node: HastNode): void => {
      const nextChildren: HastNode[] = [];
      for (const child of node.children ?? []) {
        if (child.type === 'text') {
          for (const character of child.value ?? '') {
            const birth = state.births[characterIndex] ?? (state.initialized ? renderTime : 0);
            state.births[characterIndex] = birth;
            const elapsed = renderTime - birth;
            const revealed = birth === 0 || elapsed >= FADE_DURATION_MS;
            nextChildren.push({
              type: 'element',
              tagName: 'span',
              properties: {
                className: revealed
                  ? ['resume-stream-char', 'resume-stream-char-revealed']
                  : ['resume-stream-char'],
                ...(revealed ? {} : { style: `animation-delay: ${-elapsed}ms` }),
              },
              children: [{ type: 'text', value: character }],
            });
            characterIndex += 1;
          }
          continue;
        }

        if (child.type === 'element') {
          if (SKIP_TAGS.has(child.tagName ?? '')) {
            characterIndex += countTextCharacters(child);
          } else {
            wrapText(child);
          }
        }
        nextChildren.push(child);
      }
      node.children = nextChildren;
    };

    const visit = (node: HastNode): void => {
      if (node.type !== 'element') {
        for (const child of node.children ?? []) visit(child);
        return;
      }
      if (SKIP_TAGS.has(node.tagName ?? '')) {
        characterIndex += countTextCharacters(node);
      } else if (BLOCK_TAGS.has(node.tagName ?? '')) {
        wrapText(node);
      } else {
        for (const child of node.children ?? []) visit(child);
      }
    };

    visit(tree as HastNode);
    state.births.length = characterIndex;
    state.initialized = true;
  };
}

function countTextCharacters(node: HastNode): number {
  if (node.type === 'text') return [...(node.value ?? '')].length;
  return (node.children ?? []).reduce((count, child) => count + countTextCharacters(child), 0);
}

export function ResumedStreamingText({ content }: { content: string }) {
  const [animationState] = useState<AnimationState>(() => ({ births: [], initialized: false }));
  const rehypePlugins = useMemo<Pluggable[]>(
    () => [createResumeAnimationPlugin(animationState)],
    [animationState],
  );

  return (
    <MessageResponse
      animated={false}
      className="resume-stream-animation"
      enableStream={false}
      rehypePlugins={rehypePlugins}
    >
      {content}
    </MessageResponse>
  );
}
