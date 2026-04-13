# Ordered Message Blocks Design

## Problem Statement

Current `StreamingMessage.tsx` renders assistant message content in a fixed order:
1. Tool calls group (all tools aggregated)
2. Reasoning/thinking block
3. Text response

This fixed order loses the temporal sequence of actual AI reasoning flow, which can be:
- Thinking → Tool call → Tool result → More thinking → Final response

User wants assistant message content blocks (thinking/tool/text) to be displayed in their actual temporal order, preserving the natural reasoning flow.

## Goals

1. **Temporal sequence**: Render content blocks in the order they actually occurred during AI reasoning
2. **Streaming support**: Real-time append rendering as SSE events arrive
3. **Compact layout**: Minimal visual spacing with type markers to distinguish blocks
4. **Minimal refactoring**: Only rendering layer changes, no backend/SSE format changes

## Non-Goals

1. Changing global conversation history order (only within single assistant message)
2. Adding timestamps or sequence numbers to blocks (array order suffices)
3. Backend SSE event format changes
4. Non-streaming historical message rendering (keep existing logic)

## Solution Overview

### Core Idea

Introduce an ordered block array state (`orderedBlocks`) that maintains the temporal sequence of content blocks. SSE events arrive → blocks appended/updated → render by iterating the array.

### Key Components

1. **OrderedBlock data structure**: Represents a single content block with type, content, and metadata
2. **Block generation logic**: SSE events mapped to block append/update operations
3. **StreamingMessage refactor**: Iterate orderedBlocks instead of fixed three-part rendering
4. **Tool block components**: Independent rendering of tool_use and tool_result blocks

## Detailed Design

### Section 1: OrderedBlock Data Structure

```typescript
interface OrderedBlock {
  type: 'text' | 'reasoning' | 'tool_use' | 'tool_result';
  id: string; // React key, unique per block
  content: string; // Text content or JSON string
  toolName?: string; // Only for tool_use
  toolId?: string; // Only for tool_use/tool_result, links use to result
  isStreaming?: boolean; // Streaming indicator
  isError?: boolean; // Only for tool_result
}
```

**Block generation logic**:

- `text` SSE event → Append new text block OR update last text block (append content)
- `reasoning` SSE event → Append new reasoning block OR update last reasoning block
- `tool_use` SSE event → Append new tool_use block with toolId
- `tool_result` SSE event → Find corresponding tool_use block by toolId, insert tool_result block after it

**Example sequence** (Thinking → Tool → Result → More Thinking → Text):

```
[
  { type: 'reasoning', id: 'r1', content: 'Analyzing files...' },
  { type: 'tool_use', id: 'tu1', toolName: 'Read', toolId: 'tool-123', content: '{"path":"..."}' },
  { type: 'tool_result', id: 'tr1', toolId: 'tool-123', content: 'File contents...' },
  { type: 'reasoning', id: 'r2', content: 'Continuing analysis...' },
  { type: 'text', id: 'txt1', content: 'Final response text' }
]
```

### Section 2: Rendering Layer Refactor

**StreamingMessage.tsx refactor**:

Remove fixed three-part rendering (ToolActionsGroup → Reasoning → MessageResponse). Replace with orderedBlocks iteration.

```tsx
export function StreamingMessage({ orderedBlocks, isStreaming, ... }) {
  return (
    <AIMessage from="assistant">
      <MessageContent>
        {orderedBlocks.map((block) => {
          switch (block.type) {
            case 'reasoning':
              return (
                <Reasoning key={block.id} isStreaming={block.isStreaming}>
                  <ReasoningTrigger />
                  <ReasoningContent>{block.content}</ReasoningContent>
                </Reasoning>
              );
            case 'tool_use':
              return (
                <ToolCallBlock 
                  key={block.id}
                  toolName={block.toolName}
                  toolId={block.toolId}
                  input={JSON.parse(block.content)}
                  status={getToolStatus(block.toolId, orderedBlocks)}
                />
              );
            case 'tool_result':
              return (
                <ToolResultBlock 
                  key={block.id}
                  content={block.content}
                  isError={block.isError}
                />
              );
            case 'text':
              return <MessageResponse key={block.id}>{block.content}</MessageResponse>;
          }
        })}
        
        {/* Fallback loading indicator when no blocks yet */}
        {isStreaming && orderedBlocks.length === 0 && (
          <div className="py-2">
            <Shimmer>{t('streaming.thinking')}</Shimmer>
          </div>
        )}
      </MessageContent>
    </AIMessage>
  );
}
```

**Tool block visual design** (compact layout, inspired by existing tool-actions-group.tsx):

- **ToolCallBlock**: Shows tool name + input summary + status indicator (running/complete)
  - Collapsible to show full input JSON
  - Visual: minimal height, left border, icon + text + status dot
  
- **ToolResultBlock**: Collapsible result content
  - Shows truncated output inline, expandable for full details
  - Error styling if isError=true
  
- Multiple consecutive tool blocks maintain visual continuity (left border line connects them)

### Section 3: Data Flow Changes

**Where to maintain orderedBlocks state?**

Option A: In ChatView.tsx (recommended)
- ChatView already manages streamingContent, toolUses, toolResults
- Add orderedBlocks as additional state
- Pass orderedBlocks to MessageList → StreamingMessage

Option B: In MessageList.tsx
- Less clean, MessageList shouldn't manage state logic
- Need to derive orderedBlocks from props

**SSE event → orderedBlocks mapping** (in ChatView.tsx):

```typescript
const [orderedBlocks, setOrderedBlocks] = useState<OrderedBlock[]>([]);

// Helper: update or append text/reasoning block
function updateOrAppendBlock(type: 'text' | 'reasoning', content: string) {
  setOrderedBlocks((prev) => {
    const lastBlock = prev[prev.length - 1];
    if (lastBlock?.type === type && lastBlock.isStreaming) {
      // Update last block (append content)
      return [...prev.slice(0, -1), { ...lastBlock, content }];
    }
    // Append new block
    return [...prev, { 
      type, 
      id: `${type}-${Date.now()}`, 
      content, 
      isStreaming: true 
    }];
  });
}

// Effect: listen to streamingContent/streamingReasoning changes
useEffect(() => {
  if (streamingContent) {
    updateOrAppendBlock('text', streamingContent);
  }
  if (streamingReasoning) {
    updateOrAppendBlock('reasoning', streamingReasoning);
  }
}, [streamingContent, streamingReasoning]);

// Effect: toolUses changes → insert tool_use blocks
useEffect(() => {
  setOrderedBlocks((prev) => {
    const newBlocks = [...prev];
    toolUses.forEach((tool) => {
      const exists = prev.some(b => b.toolId === tool.id);
      if (!exists) {
        newBlocks.push({
          type: 'tool_use',
          id: `tu-${tool.id}`,
          toolName: tool.name,
          toolId: tool.id,
          content: JSON.stringify(tool.input),
          isStreaming: true,
        });
      }
    });
    return newBlocks;
  });
}, [toolUses]);

// Effect: toolResults changes → insert tool_result blocks after corresponding tool_use
useEffect(() => {
  setOrderedBlocks((prev) => {
    const newBlocks = [...prev];
    toolResults.forEach((result) => {
      const exists = prev.some(b => b.toolId === result.tool_use_id && b.type === 'tool_result');
      if (!exists) {
        const toolUseIdx = prev.findIndex(b => b.toolId === result.tool_use_id && b.type === 'tool_use');
        if (toolUseIdx !== -1) {
          newBlocks.splice(toolUseIdx + 1, 0, {
            type: 'tool_result',
            id: `tr-${result.tool_use_id}`,
            toolId: result.tool_use_id,
            content: result.content,
            isError: result.is_error,
            isStreaming: false,
          });
        }
      }
    });
    return newBlocks;
  });
}, [toolResults]);

// Stream end: mark all blocks as non-streaming
useEffect(() => {
  if (!isStreaming && orderedBlocks.length > 0) {
    setOrderedBlocks((prev) => prev.map(b => ({ ...b, isStreaming: false })));
  }
}, [isStreaming]);
```

**Pass orderedBlocks to MessageList**:

```tsx
<MessageList
  messages={messages}
  orderedBlocks={orderedBlocks} // NEW
  isStreaming={isStreaming}
  ...
/>
```

### Section 4: Error Handling & Edge Cases

**1. Empty block array**
- When orderedBlocks.length === 0 && isStreaming === true, show "Thinking..." loading indicator (preserve existing behavior)

**2. Block uniqueness**
- Each block must have unique id to avoid React key conflicts
- text/reasoning: `${type}-${timestamp}` or `${type}-${index}`
- tool_use/tool_result: use toolId as unique identifier

**3. Streaming state transition**
- When stream ends (isStreaming=false), all blocks' isStreaming set to false
- Triggers: collapsible state persistence, tool status update (running → complete)

**4. Tool block without result**
- Some tools may have no tool_result (e.g., permission denied)
- tool_use block status should show "denied" or "error"
- Derive status from orderedBlocks: if tool_use has no subsequent tool_result with same toolId, status = running/denied

**5. Multiple reasoning blocks separation**
- If multiple reasoning blocks exist (thinking → tool → more thinking), each block independently collapsible
- User can expand each separately to inspect reasoning at different stages

**6. Concurrent tool calls**
- Multiple tool_use blocks may appear before any tool_result
- Preserve insertion order, render in sequence
- When tool_result arrives, insert after corresponding tool_use

## Implementation Plan

### Phase 1: Data Structure & State

1. Define OrderedBlock interface in `src/types/index.ts` or inline in ChatView
2. Add orderedBlocks state in ChatView.tsx
3. Implement updateOrAppendBlock helper function
4. Add effects to build orderedBlocks from SSE event data

### Phase 2: Rendering Components

1. Create ToolCallBlock component (`src/components/chat/ToolCallBlock.tsx`)
   - Props: toolName, toolId, input, status
   - Visual: compact row, collapsible for input details
   
2. Create ToolResultBlock component (`src/components/chat/ToolResultBlock.tsx`)
   - Props: content, isError
   - Visual: collapsible, error styling when isError
   
3. Refactor StreamingMessage.tsx
   - Replace fixed rendering with orderedBlocks iteration
   - Add switch/case for each block type
   - Preserve fallback loading indicator

### Phase 3: Integration & Testing

1. Pass orderedBlocks from ChatView → MessageList → StreamingMessage
2. Test streaming scenarios:
   - Thinking → Tool → Text
   - Thinking → Tool → Result → More Thinking → Tool → Text
   - Multiple concurrent tools
   - Tool without result
   
3. Visual regression testing
   - Compact layout verification
   - Block separation clarity
   - Collapsible behavior

### Phase 4: Cleanup & Optimization

1. Remove unused ToolActionsGroup in StreamingMessage (or keep for non-streaming historical messages)
2. Ensure backward compatibility for historical messages
3. Performance optimization: memoize block rendering, avoid unnecessary re-renders

## Files Changed

### New Files

- `src/components/chat/ToolCallBlock.tsx` (tool_use block rendering)
- `src/components/chat/ToolResultBlock.tsx` (tool_result block rendering)

### Modified Files

- `src/types/index.ts` (add OrderedBlock interface, optional)
- `src/components/chat/ChatView.tsx` (add orderedBlocks state and effects)
- `src/components/chat/MessageList.tsx` (accept orderedBlocks prop)
- `src/components/chat/StreamingMessage.tsx` (major refactor: iterate orderedBlocks)

### Potentially Deprecated

- `src/components/ai-elements/tool-actions-group.tsx` (may be replaced by ToolCallBlock/ToolResultBlock for streaming messages)

## Backward Compatibility

- Non-streaming historical messages: keep existing rendering logic (MessageItem uses MessageContentBlock)
- Existing MessageContentBlock type unchanged
- SSE event format unchanged
- Only affects streaming assistant message rendering

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Block insertion order incorrect | Test edge cases: concurrent tools, missing results |
| Visual clutter with many blocks | Compact design, collapsible blocks, limit displayed content |
| Performance with many blocks | Memoization, limit block array size, virtual rendering if needed |
| Breaking historical message rendering | Separate rendering paths: streaming vs historical |

## Success Criteria

1. Streaming assistant message content blocks rendered in actual temporal order
2. Multiple reasoning/tool blocks correctly separated and independently collapsible
3. Compact visual layout with clear type markers
4. No regression in non-streaming historical message rendering
5. Passes visual regression tests for streaming scenarios