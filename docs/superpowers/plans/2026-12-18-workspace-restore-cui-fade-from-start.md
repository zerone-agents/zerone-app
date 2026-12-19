# 工作区还原时 CUI 从首帧开始渐显 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 CUI 内容在工作区还原的第一帧开始 200ms 线性渐显，同时保留 320px 对布局与交互准入的控制。

**Architecture:** 保持 `hidden / restoring / visible` 作为布局与交互阶段，新增独立透明度状态。通过双 `requestAnimationFrame` 建立 `restoring + opacity: 0` 的可绘制基线，再用 restore generation 管理动画帧取消与陈旧回调。普通 in-flow 模式同时渐宽渐显，overlay 模式只渐显。

**Tech Stack:** React、TypeScript、Tailwind CSS、Node test runner、react-test-renderer、Playwright、Electron。

## Global Constraints

- `WORKSPACE_LIMITS.conversationMinWidth` 保持 `320`，不调整数值。
- 透明度过渡固定为 `duration-200 ease-linear`，并保留 `motion-reduce:transition-none`。
- 必须使用双 `requestAnimationFrame`，单 rAF 不作为绘制屏障。
- 只有再次全屏、开始新的还原、组件卸载、`isSession` 变为 false 可以取消动画；`restoring → visible` 不得取消。
- `isSession` 变为 false 时：全屏状态复位为 `hidden + opacity: 0`，非全屏状态复位为 `visible + opacity: 1`，并清空工作区宽度缓存。
- overlay 模式工作区 grid 贡献为 `0`，CUI 直接使用完整可用宽度，只播放透明度渐显。
- 不改变工作区宽度持久化、Tab、终端、文件预览、observer 时序修复或 Todo Portal 弹层。
- 所有用户可见文案继续走 i18n；本计划不新增文案。
- 前置第三轮修复必须先独立提交并包含在本 PR，再实施首帧渐显。

---

### Task 1: 提交第三轮评审前置修复

**Files:**
- Modify: `src/components/chat/ChatSessionShell.tsx`
- Modify: `src/components/chat/SessionTodoCapsule.tsx`
- Modify: `src/components/workspace/RightWorkspacePanel.tsx`
- Modify: `src/__tests__/unit/chat-session-shell.test.ts`
- Modify: `src/__tests__/unit/todo-capsule-setting.test.ts`
- Modify: `src/__tests__/unit/workspace-ui.test.ts`
- Modify: `src/__tests__/e2e/right-workspace.spec.ts`
- Modify: `docs/superpowers/specs/2026-12-18-workspace-restore-cui-fade-design.md`

**Interfaces:**
- Consumes: 当前工作区中已完成的 observer 顺序修复、`onGridContributionChange` 重命名、`overflow-visible` 与 Todo Portal Popover。
- Produces: 一个干净的前置修复提交，后续首帧渐显实现基于该提交继续。

- [x] **Step 1: 审查前置修复差异**

Run:

```bash
git diff --check
git diff --stat
git diff -- src/components/chat/ChatSessionShell.tsx src/components/chat/SessionTodoCapsule.tsx src/components/workspace/RightWorkspacePanel.tsx src/__tests__/unit/chat-session-shell.test.ts src/__tests__/unit/todo-capsule-setting.test.ts src/__tests__/unit/workspace-ui.test.ts src/__tests__/e2e/right-workspace.spec.ts docs/superpowers/specs/2026-12-18-workspace-restore-cui-fade-design.md
```

Expected: 只包含第三轮评审要求的修复，不包含首帧渐显的新透明度状态或双 rAF。

- [x] **Step 2: 复跑前置修复门禁**

Run:

```bash
npm run test:unit
npx playwright test src/__tests__/e2e/right-workspace.spec.ts --reporter=line
npm run lint
npm run typecheck
git diff --check
```

Expected: 单元测试全绿，右工作区 E2E 全绿，lint 0 errors，typecheck 通过。

- [x] **Step 3: 提交前置修复**

```bash
git add src/components/chat/ChatSessionShell.tsx src/components/chat/SessionTodoCapsule.tsx src/components/workspace/RightWorkspacePanel.tsx src/__tests__/unit/chat-session-shell.test.ts src/__tests__/unit/todo-capsule-setting.test.ts src/__tests__/unit/workspace-ui.test.ts src/__tests__/e2e/right-workspace.spec.ts
git add -f docs/superpowers/specs/2026-12-18-workspace-restore-cui-fade-design.md
git commit -m "fix(workspace): 修复还原测量竞态与弹层裁剪"
```

Expected: 第三轮前置修复成为独立提交，工作树剩余首帧渐显任务未实现。

---

### Task 2: 编写首帧渐显的失败单元测试

**Files:**
- Modify: `src/__tests__/unit/chat-session-shell.test.ts`

**Interfaces:**
- Consumes: Task 1 提交后的 `ChatSessionShell` 当前接口。
- Produces: 覆盖双 rAF、阈值先命中、快速再次全屏、overlay、全屏从未提交、`isSession` 复位与卸载取消的失败测试。

- [x] **Step 1: 增加动态 segment 与假 rAF 基础设施**

将模块加载器中的固定 segment 替换为可变变量：

```ts
let selectedSegment: string | null = 'session';

moduleLoader._load = (request, parent, isMain) => {
  if (request === 'next/navigation') {
    return { useSelectedLayoutSegment: () => selectedSegment };
  }
  if (request === '@/components/workspace/RightWorkspacePanel') {
    return { RightWorkspacePanel };
  }
  return originalLoad.call(moduleLoader, request, parent, isMain);
};
```

在 `ResizeObserver` fake 后增加：

```ts
const originalRequestAnimationFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
const originalCancelAnimationFrame = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
let nextAnimationFrameId = 1;
const animationFrames = new Map<number, FrameRequestCallback>();

globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
  const id = nextAnimationFrameId++;
  animationFrames.set(id, callback);
  return id;
}) as typeof requestAnimationFrame;

globalThis.cancelAnimationFrame = ((id: number) => {
  animationFrames.delete(id);
}) as typeof cancelAnimationFrame;

function runAnimationFrame() {
  const callbacks = [...animationFrames.values()];
  animationFrames.clear();
  act(() => {
    for (const callback of callbacks) callback(0);
  });
}
```

在 `beforeEach` 中重置：

```ts
beforeEach(() => {
  containerWidth = 1000;
  panelProps = {};
  shellNode = null;
  resizeObservers.length = 0;
  selectedSegment = 'session';
  animationFrames.clear();
  nextAnimationFrameId = 1;
});
```

提取元素构造与重渲染 helper：

```ts
function shellElement() {
  return createElement(
    ChatSessionShell,
    null,
    createElement('div', { 'data-testid': 'conversation-content' }, 'CUI'),
  );
}

function rerenderShell(root: ReactTestRenderer) {
  act(() => root.update(shellElement()));
}
```

将 `renderShell` 中的内联 `createElement(ChatSessionShell, ...)` 替换为 `shellElement()`。

- [x] **Step 2: 更新首个阈值测试为“先渐显，后阈值”**

将 `grows the conversation pane before revealing its content at the minimum width` 中 `enterRestoring` 到 `reportWorkspaceWidth(680)` 的部分替换为：

```ts
    enterRestoring(root);
    const restoring = shellLayout(root);
    assert.equal(restoring.columns, 'minmax(0, 1fr) auto');
    assert.equal(restoring.paneClassName.split(/\s+/).includes('hidden'), false);
    assert.equal(restoring.paneClassName.split(/\s+/).includes('overflow-hidden'), true);
    assert.equal(restoring.paneClassName.split(/\s+/).includes('overflow-visible'), false);
    assert.equal(restoring.ariaHidden, true);
    assert.equal(restoring.inert, true);
    assert.equal(restoring.paneOpacity, 0);
    assert.match(restoring.workspaceClassName, /col-start-2/);

    reportWorkspaceWidth(700);
    assert.equal(shellLayout(root).visible, false, '300px available must keep content inert');
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 0, 'the first frame only establishes the transparent baseline');

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1, 'the second frame starts the fade before the 320px threshold');
    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).inert, true);

    reportWorkspaceWidth(680);
    const visible = shellLayout(root);
    assert.equal(visible.visible, true, '320px available must enable interaction');
    assert.equal(visible.columns, 'minmax(320px, 1fr) auto');
    assert.equal(visible.ariaHidden, false);
    assert.equal(visible.inert, false);
    assert.equal(visible.paneOpacity, 1);
    assert.equal(visible.paneClassName.split(/\s+/).includes('overflow-visible'), true);
    assert.equal(visible.paneClassName.split(/\s+/).includes('overflow-hidden'), false);
    assert.match(visible.workspaceClassName, /col-start-2/);
    assert.match(visible.paneClassName, /transition-opacity/);
    assert.match(visible.paneClassName, /duration-200/);
    assert.match(visible.paneClassName, /ease-linear/);
    assert.match(visible.paneClassName, /motion-reduce:transition-none/);
```

- [x] **Step 3: 更新快速还原测试的透明度断言**

在 `reveals after restore when fullscreen never committed` 的最终断言中增加：

```ts
    assert.equal(shellLayout(root).paneOpacity, 1);
    assert.equal(animationFrames.size, 0);
```

在 `measures fresh panel width before revealing after a committed rapid restore` 中将末尾改为：

```ts
    reportWorkspaceWidth(680);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
```

- [x] **Step 4: 更新再次全屏与宽度测试**

在 `re-hides immediately when fullscreen is entered during restore` 中，将 `enterRestoring(root);` 后增加第一帧，并在再次全屏后断言帧被取消：

```ts
    enterRestoring(root);
    runAnimationFrame();
    reportWorkspaceWidth(750);
    assert.equal(shellLayout(root).visible, false);

    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr)');
    assert.equal(shellLayout(root).paneOpacity, 0);
    assert.equal(animationFrames.size, 0);
    assert.match(shellLayout(root).workspaceClassName, /col-start-1/);
```

在 `uses content-box width and re-evaluates when the shell observer fires` 的最终断言中增加：

```ts
    assert.equal(shellLayout(root).paneOpacity, 0);
    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
```

在 `reveals the conversation when the workspace closes during restore` 的最终断言中增加：

```ts
    assert.equal(shellLayout(root).paneOpacity, 0);
    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
```

- [x] **Step 5: 增加阈值先命中与新还原重置测试**

```ts
test('finishes the fade when the 320px threshold arrives before the second frame', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    reportWorkspaceWidth(680);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('starts a fresh transparent baseline when a new restore begins', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    runAnimationFrame();
    assert.equal(animationFrames.size, 1);

    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(animationFrames.size, 0);
    act(() => panelProps.onFullscreenChange?.(false));
    assert.equal(shellLayout(root).paneOpacity, 0);
    assert.equal(animationFrames.size, 1);

    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 0);
    runAnimationFrame();
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});
```

- [x] **Step 6: 增加 overlay 还原测试**

```ts
test('fades without width growth when overlay restore immediately satisfies the threshold', () => {
  containerWidth = 400;
  const root = renderShell(0);
  try {
    enterRestoring(root, 400);
    reportWorkspaceWidth(0);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 0);

    runAnimationFrame();
    runAnimationFrame();
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});
```

- [x] **Step 7: 增加离开会话页复位与卸载取消测试**

```ts
test('resets a cancelled restore when leaving and re-entering a session', () => {
  const root = renderShell();
  try {
    enterRestoring(root);
    runAnimationFrame();

    selectedSegment = null;
    rerenderShell(root);
    assert.equal(animationFrames.size, 0);

    selectedSegment = 'session';
    rerenderShell(root);
    assert.equal(shellLayout(root).visible, true);
    assert.equal(shellLayout(root).inert, false);
    assert.equal(shellLayout(root).paneOpacity, 1);
  } finally {
    act(() => root.unmount());
  }
});

test('restores fullscreen state after leaving and re-entering a session', () => {
  const root = renderShell();
  try {
    act(() => panelProps.onFullscreenChange?.(true));
    assert.equal(shellLayout(root).paneOpacity, 0);

    selectedSegment = null;
    rerenderShell(root);
    selectedSegment = 'session';
    rerenderShell(root);

    assert.equal(shellLayout(root).visible, false);
    assert.equal(shellLayout(root).inert, true);
    assert.equal(shellLayout(root).paneOpacity, 0);
    assert.equal(shellLayout(root).columns, 'minmax(0, 1fr)');
  } finally {
    act(() => root.unmount());
  }
});

test('cancels a pending restore frame on unmount', () => {
  const root = renderShell();
  enterRestoring(root);
  runAnimationFrame();
  assert.equal(animationFrames.size, 1);

  act(() => root.unmount());
  assert.equal(animationFrames.size, 0);
});
```

- [x] **Step 8: 恢复全局 rAF 并运行红灯**

将文件末尾现有的 `test.after` 替换为同时恢复 `ResizeObserver` 与 rAF 的版本：

```ts
test.after(() => {
  if (originalResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', originalResizeObserver);
  else Reflect.deleteProperty(globalThis, 'ResizeObserver');
  if (originalRequestAnimationFrame) Object.defineProperty(globalThis, 'requestAnimationFrame', originalRequestAnimationFrame);
  else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  if (originalCancelAnimationFrame) Object.defineProperty(globalThis, 'cancelAnimationFrame', originalCancelAnimationFrame);
  else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
});
```

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/chat-session-shell.test.ts
```

Expected: FAIL；失败点应集中在 `paneOpacity` 仍由 `conversationVisible` 决定、没有双 rAF、没有 `isSession` 复位。

---

### Task 3: 实现独立透明度与双 rAF 生命周期

**Files:**
- Modify: `src/components/chat/ChatSessionShell.tsx`

**Interfaces:**
- Consumes: Task 1 的 `ConversationPhase`、`maybeRevealConversation`、`handleWorkspaceFullscreenChange`、`handleWorkspaceWidthChange`。
- Produces: `conversationOpacity` 状态、`cancelRestoreAnimation`、`startRestoreAnimation`、`isSession` 复位逻辑。

- [x] **Step 1: 增加透明度状态与动画 refs**

在 `conversationPhase` 状态后增加：

```ts
  const [conversationOpacity, setConversationOpacity] = useState(1);
```

在现有 refs 后增加：

```ts
  const restoreGenerationRef = useRef(0);
  const animationFrameRef = useRef<number | null>(null);
```

- [x] **Step 2: 增加取消与开始动画 callbacks**

在 `maybeRevealConversation` 后增加：

```ts
  const cancelRestoreAnimation = useCallback(() => {
    restoreGenerationRef.current += 1;
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
  }, []);

  const startRestoreAnimation = useCallback(() => {
    cancelRestoreAnimation();
    const generation = restoreGenerationRef.current;
    setConversationOpacity(0);
    animationFrameRef.current = requestAnimationFrame(() => {
      if (restoreGenerationRef.current !== generation) return;
      animationFrameRef.current = requestAnimationFrame(() => {
        if (restoreGenerationRef.current !== generation) return;
        animationFrameRef.current = null;
        setConversationOpacity(1);
      });
    });
  }, [cancelRestoreAnimation]);
```

- [x] **Step 3: 更新全屏/还原事件处理**

将 `handleWorkspaceFullscreenChange` 替换为：

```ts
  const handleWorkspaceFullscreenChange = useCallback((nextFullscreen: boolean) => {
    const wasFullscreen = workspaceFullscreenRef.current;
    workspaceFullscreenRef.current = nextFullscreen;
    setWorkspaceFullscreen(nextFullscreen);

    if (nextFullscreen) {
      cancelRestoreAnimation();
      conversationPhaseRef.current = 'hidden';
      setConversationPhase('hidden');
      setConversationOpacity(0);
      return;
    }

    if (wasFullscreen) {
      conversationPhaseRef.current = 'restoring';
      setConversationPhase('restoring');
      if (!committedWorkspaceFullscreenRef.current) {
        setConversationOpacity(1);
      } else {
        startRestoreAnimation();
      }
      if (!committedWorkspaceFullscreenRef.current) maybeRevealConversation();
    }
  }, [cancelRestoreAnimation, maybeRevealConversation, startRestoreAnimation]);
```

- [x] **Step 4: 增加 isSession 复位与卸载清理**

在 committed fullscreen 的 `useLayoutEffect` 后增加：

```ts
  /* eslint-disable react-hooks/set-state-in-effect -- reset persisted shell state when leaving a session route */
  useLayoutEffect(() => {
    if (isSession) return;
    cancelRestoreAnimation();
    workspaceWidthRef.current = 0;
    const nextPhase = workspaceFullscreenRef.current ? 'hidden' : 'visible';
    conversationPhaseRef.current = nextPhase;
    setConversationPhase(nextPhase);
    setConversationOpacity(workspaceFullscreenRef.current ? 0 : 1);
  }, [cancelRestoreAnimation, isSession]);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => () => cancelRestoreAnimation(), [cancelRestoreAnimation]);
```

- [x] **Step 5: 将 pane opacity 改为独立状态**

将 pane style 中的：

```ts
opacity: conversationVisible ? 1 : 0
```

替换为：

```ts
opacity: conversationOpacity
```

- [x] **Step 6: 运行单元测试验证绿灯**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron ./node_modules/tsx/dist/cli.mjs --test --import ./src/__tests__/unit/setup.ts src/__tests__/unit/chat-session-shell.test.ts
```

Expected: PASS；所有新增生命周期与边界测试通过。

- [x] **Step 7: 运行静态检查**

Run:

```bash
npm run lint -- src/components/chat/ChatSessionShell.tsx src/__tests__/unit/chat-session-shell.test.ts
npm run typecheck
git diff --check
```

Expected: lint 0 errors，typecheck 通过。

---

### Task 4: 增加真实浏览器帧采样回归

**Files:**
- Modify: `src/__tests__/e2e/right-workspace.spec.ts`

**Interfaces:**
- Consumes: `data-conversation-pane`、`button[aria-label="Restore"]`、现有 `seedWorkspace` 与 `createFileTab`。
- Produces: 普通 in-flow 与 overlay 两种模式的计算后 opacity/宽度帧采样断言。

- [x] **Step 1: 增加帧采样 helper**

在 `visiblePanel` helper 后增加：

```ts
async function sampleRestoreFade(page: Page) {
  return page.evaluate(async () => {
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Restore"]');
    const pane = document.querySelector<HTMLElement>('[data-conversation-pane]');
    if (!button || !pane) throw new Error('Restore control or conversation pane is missing');

    button.click();
    const samples: Array<{ opacity: number; width: number }> = [];
    for (let index = 0; index < 20; index += 1) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      samples.push({
        opacity: Number(getComputedStyle(pane).opacity),
        width: pane.getBoundingClientRect().width,
      });
    }
    return samples;
  });
}

function expectFadeSamples(samples: Array<{ opacity: number; width: number }>) {
  expect(samples[0].opacity).toBeLessThan(0.2);
  expect(samples[samples.length - 1].opacity).toBeGreaterThan(0.9);
  expect(samples.some(sample => sample.opacity > 0.1 && sample.opacity < 0.9)).toBe(true);
  for (let index = 1; index < samples.length; index += 1) {
    expect(samples[index].opacity).toBeGreaterThanOrEqual(samples[index - 1].opacity - 0.01);
  }
}
```

- [x] **Step 2: **增加普通 in-flow 帧采样测试**

在 `maximizes over the conversation and restores the normal layout` 后增加：

```ts
test('starts fading CUI on the first restore frame in normal layout', async ({ page }) => {
  await createFileTab(page);
  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await expect(page.locator('[data-conversation-pane]')).toBeHidden();

  const samples = await sampleRestoreFade(page);
  expectFadeSamples(samples);
  expect(samples[samples.length - 1].width).toBeGreaterThan(samples[0].width + 50);
});
```

- [x] **Step 3: 增加 overlay 帧采样测试**

在 responsive file tree describe 的 overlay 测试后增加：

```ts
test('fades CUI without width growth when restoring in overlay mode', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await seedWorkspace(page);
  const workspace = page.locator('aside[aria-label="Right Workspace"]');
  await expect(workspace).toHaveCSS('position', 'fixed');

  await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
  await expect(page.locator('[data-conversation-pane]')).toBeHidden();

  const samples = await sampleRestoreFade(page);
  expectFadeSamples(samples);
  const widths = samples.map(sample => sample.width);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
});
```

- [x] **Step 4: 运行浏览器回归**

Run:

```bash
npx playwright test src/__tests__/e2e/right-workspace.spec.ts --grep "starts fading CUI|fades CUI without width growth" --reporter=line
```

Expected: PASS；首帧 opacity 接近 0，后续帧单调增加到 1；overlay 宽度保持不变。

---

### Task 5: 全量验证、提交实现并更新 PR

**Files:**
- Modify: `src/components/chat/ChatSessionShell.tsx`
- Modify: `src/__tests__/unit/chat-session-shell.test.ts`
- Modify: `src/__tests__/e2e/right-workspace.spec.ts`

**Interfaces:**
- Consumes: Task 1–4 的前置修复、单元测试与浏览器回归。
- Produces: 可评审的首帧渐显实现提交与更新后的 PR 描述。

- [x] **Step 1: 运行完整门禁**

Run:

```bash
npm run test:unit
npx playwright test src/__tests__/e2e/right-workspace.spec.ts --reporter=line
npm run test:session-input:e2e
npm run lint
npm run typecheck
git diff --check
```

Expected: 单元测试全绿，右工作区 E2E 全绿，会话输入 E2E 全绿，lint 0 errors，typecheck 通过。

- [x] **Step 2: 审查最终差异**

Run:

```bash
git diff --stat
git diff -- src/components/chat/ChatSessionShell.tsx src/__tests__/unit/chat-session-shell.test.ts src/__tests__/e2e/right-workspace.spec.ts
```

Expected: 只包含首帧渐显实现与回归测试；不包含临时诊断代码、固定 `waitForTimeout` 或无关重构。

- [x] **Step 3: 提交实现**

```bash
git add src/components/chat/ChatSessionShell.tsx src/__tests__/unit/chat-session-shell.test.ts src/__tests__/e2e/right-workspace.spec.ts
git commit -m "feat(workspace): 从还原首帧渐显会话内容"
```

- [x] **Step 4: 推送并更新 PR 描述**

```bash
git push
gh pr edit 263 --body-file /tmp/zerone-cui-fade-pr.md
```

Expected: PR #263 包含前置修复、设计文档与首帧渐现实现；CI 重新运行。

- [x] **Step 5: 请求重新评审并等待 CI**

Run:

```bash
gh pr view 263 --json url,headRefOid,reviewDecision,statusCheckRollup
```

Expected: 最新 head 为本计划最终提交，CI 全绿，reviewDecision 等待 GitHub Approve；不得自行合并。
