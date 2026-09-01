export interface OAuthAttempt<T> {
  readonly id: number;
  readonly resolve: (value: T | null) => void;
  readonly reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export class OAuthAttemptTracker<T> {
  private nextId = 0;
  private active: OAuthAttempt<T> | null = null;

  get current(): OAuthAttempt<T> | null {
    return this.active;
  }

  start(
    resolve: (value: T | null) => void,
    reject: (error: unknown) => void,
  ): OAuthAttempt<T> {
    this.cancelCurrent();
    const attempt: OAuthAttempt<T> = {
      id: ++this.nextId,
      resolve,
      reject,
      timer: null,
    };
    this.active = attempt;
    return attempt;
  }

  setTimer(attempt: OAuthAttempt<T>, timer: ReturnType<typeof setTimeout>): boolean {
    if (this.active !== attempt) {
      clearTimeout(timer);
      return false;
    }
    attempt.timer = timer;
    return true;
  }

  takeCurrent(): OAuthAttempt<T> | null {
    const attempt = this.active;
    if (!attempt) return null;
    this.active = null;
    if (attempt.timer) {
      clearTimeout(attempt.timer);
      attempt.timer = null;
    }
    return attempt;
  }

  cancelCurrent(): boolean {
    const attempt = this.takeCurrent();
    if (!attempt) return false;
    attempt.resolve(null);
    return true;
  }

  rejectIfCurrent(attempt: OAuthAttempt<T>, error: unknown): boolean {
    if (this.active !== attempt) return false;
    this.takeCurrent();
    attempt.reject(error);
    return true;
  }
}
