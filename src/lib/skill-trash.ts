export class SkillTrashError extends Error {
  code: 'TRASH_UNAVAILABLE' | 'TRASH_FAILED';
  constructor(code: SkillTrashError['code'], message: string) {
    super(message);
    this.name = 'SkillTrashError';
    this.code = code;
  }
}

type TrashHandler = (targetPath: string) => Promise<void>;

let testTrashHandler: TrashHandler | undefined;

/** Test seam: allows unit tests to mock Electron shell.trashItem behavior. */
export function setSkillTrashHandlerForTests(handler?: TrashHandler): TrashHandler | undefined {
  const previous = testTrashHandler;
  testTrashHandler = handler;
  return previous;
}

export function getSkillTrashHandlerForTests(): TrashHandler | undefined {
  return testTrashHandler;
}

/**
 * Move a user-visible skill directory to the OS Trash through Electron's
 * main process. On any failure the original directory is left untouched.
 */
export async function trashSkillItem(targetPath: string): Promise<void> {
  if (testTrashHandler) {
    await testTrashHandler(targetPath);
    return;
  }
  const port = process.env.ZERONE_MAIN_CONTROL_PORT;
  const token = process.env.ZERONE_MAIN_CONTROL_TOKEN;
  if (!port || !token) {
    throw new SkillTrashError('TRASH_UNAVAILABLE', 'Trash is only available inside the desktop app');
  }
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/trash-item`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: targetPath }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new SkillTrashError(
      'TRASH_UNAVAILABLE',
      error instanceof Error ? `Trash service unavailable: ${error.message}` : 'Trash service unavailable',
    );
  }
  if (!response.ok) {
    throw new SkillTrashError('TRASH_FAILED', `Failed to move skill to Trash (${response.status})`);
  }
}
