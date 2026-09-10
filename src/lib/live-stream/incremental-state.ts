import type { AgentRuntimeEvent, StreamingBlock } from '@/types';
import type { ServerStreamState } from '../stream-registry/types';
import { applyRuntimeEvent } from '../stream-registry/apply-runtime-event';
import { updateOrAppendChildTextBlock, updateOrAppendTextBlock } from '../stream-session-manager/stream-blocks';
import type { ProjectionClock } from './projection-clock';

/** Joins only when a view or a structural boundary actually reads the value. */
class ChunkedText {
  private parts: string[];
  private cached: string;
  private dirty = false;
  length: number;
  constructor(initial: string, private readonly onJoin: () => void) {
    this.parts = initial ? [initial] : [];
    this.cached = initial;
    this.length = initial.length;
  }
  append(value: string): void {
    if (!value) return;
    this.parts.push(value); this.length += value.length; this.dirty = true;
  }
  read(): string {
    if (this.dirty) {
      this.cached = this.parts.join('');
      this.parts = [this.cached];
      this.dirty = false;
      this.onJoin();
    }
    return this.cached;
  }
}

const pathFor = (parent?: string, task?: number) => JSON.stringify([parent ?? null, task ?? null]);
const rootPath = pathFor();

class IncrementalState {
  private buffers = new Map<string, ChunkedText>();
  private tails = new Map<string, { kind: 'text' | 'reasoning'; block: StreamingBlock; buffer: ChunkedText }>();
  readonly metrics = { materializations: 0, appendedCodeUnits: 0 };

  constructor(private readonly state: ServerStreamState) {
    for (const [property, key] of [
      ['accumulatedText', `${rootPath}:text`],
      ['accumulatedReasoning', `${rootPath}:reasoning`],
      ['toolOutputAccumulated', 'output'],
    ] as const) {
      this.buffers.set(key, this.create(state[property]));
      Object.defineProperty(state, property, { enumerable: true, configurable: true,
        get: () => this.buffers.get(key)!.read(),
        set: (value: string) => { this.buffers.set(key, this.create(value)); this.tails.delete(rootPath); },
      });
    }
    // Recovery snapshots contain full child values; seed each task's current segment.
    for (const parent of state.streamingBlocksArray) {
      for (const block of parent.children ?? []) {
        const path = pathFor(parent.toolId, block.taskIndex);
        if (block.type === 'tool_use') {
          this.buffers.delete(`${path}:text`); this.buffers.delete(`${path}:reasoning`);
        } else if (block.type === 'text' || block.type === 'reasoning') {
          this.buffers.set(`${path}:${block.type}`, this.create(block.content));
        }
      }
    }
  }

  private create(initial = ''): ChunkedText {
    return new ChunkedText(initial, () => { this.metrics.materializations++; });
  }

  apply(event: AgentRuntimeEvent): void {
    this.state.lastEventTime = Date.now();
    if (event.type === 'text' || event.type === 'reasoning') {
      const path = event.parent_tool_use_id ? pathFor(event.parent_tool_use_id, event.task_index) : rootPath;
      const key = `${path}:${event.type}`;
      let buffer = this.buffers.get(key);
      if (!buffer) this.buffers.set(key, buffer = this.create());
      this.metrics.appendedCodeUnits += event.data.length;
      const tail = this.tails.get(path);
      if (tail?.kind === event.type && tail.block.isStreaming) {
        buffer.append(event.data);
        if (tail.buffer !== buffer) tail.buffer.append(event.data);
        return;
      }
      const previous = event.parent_tool_use_id
        ? this.state.streamingBlocksArray.find(item => item.type === 'tool_use' && item.toolId === event.parent_tool_use_id)
          ?.children?.findLast(item => item.taskIndex === event.task_index)
        : this.state.streamingBlocksArray.at(-1);
      // The aggregate spans all text of this kind, but a displayed block owns only its segment.
      // A recovered streaming tail seeds from its block, not from the aggregate transcript.
      const seed = previous?.type === event.type && previous.isStreaming ? previous.content : '';
      const segment = !seed && buffer.length === 0 ? buffer : this.create(seed);
      buffer.append(event.data);
      if (segment !== buffer) segment.append(event.data);
      let block: StreamingBlock | undefined;
      if (event.parent_tool_use_id) {
        updateOrAppendChildTextBlock(this.state, event.parent_tool_use_id, event.type, '', event.task_index, event.task_description);
        const parent = this.state.streamingBlocksArray.find(item => item.type === 'tool_use' && item.toolId === event.parent_tool_use_id);
        block = parent?.children?.findLast(item => item.taskIndex === event.task_index);
      } else {
        updateOrAppendTextBlock(this.state, event.type, '');
        block = this.state.streamingBlocksArray.at(-1);
      }
      if (block) {
        const content = segment;
        Object.defineProperty(block, 'content', { enumerable: true, configurable: true, get: () => content.read() });
        this.tails.set(path, { kind: event.type, block, buffer: segment });
      }
      return;
    }
    if (event.type === 'tool_output') {
      try { if (JSON.parse(event.data)?._progress) return; } catch { /* raw output */ }
      const output = this.buffers.get('output')!;
      if (output.length) output.append('\n');
      output.append(event.data);
      this.metrics.appendedCodeUnits += event.data.length;
      return;
    }
    // Structural events retain the established semantics; only they rebuild block topology.
    if (['tool_use', 'tool_use_pending', 'tool_result', 'subagent_done', 'compact', 'status', 'result', 'error'].includes(event.type)) this.tails.clear();
    applyRuntimeEvent(this.state, event);
    if (event.type === 'tool_use' && event.parent_tool_use_id) {
      try {
        const tool = JSON.parse(event.data);
        if (tool && typeof tool.id === 'string') {
          const path = pathFor(event.parent_tool_use_id, event.task_index);
          this.buffers.delete(`${path}:text`); this.buffers.delete(`${path}:reasoning`);
        }
      } catch { /* malformed structural event did not establish a boundary */ }
    }
  }
}

const states = new WeakMap<ServerStreamState, IncrementalState>();
export function applyIncrementalRuntimeEvent(state: ServerStreamState, event: AgentRuntimeEvent & { projectionClock?: ProjectionClock }): void {
  state.projectionClock = event.projectionClock;
  let incremental = states.get(state);
  if (!incremental) states.set(state, incremental = new IncrementalState(state));
  incremental.apply(event);
}

export function getIncrementalMetrics(state: ServerStreamState): { materializations: number; appendedCodeUnits: number } {
  return { ...(states.get(state)?.metrics ?? { materializations: 0, appendedCodeUnits: 0 }) };
}
