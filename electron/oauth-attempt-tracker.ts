export interface OAuthAttempt<T> {
  readonly promise: Promise<T | null>;
  readonly resolve: (value: T | null) => void;
  readonly reject: (error: unknown) => void;
  onFinish?: () => void;
  state: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export class OAuthAttemptTracker<T> {
  private active: OAuthAttempt<T> | null = null;

  get current(): OAuthAttempt<T> | null {
    return this.active;
  }

  start(): { attempt: OAuthAttempt<T>; created: boolean } {
    if (this.active) return { attempt: this.active, created: false };
    let resolve!: (value: T | null) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T | null>((nextResolve, nextReject) => {
      resolve = nextResolve;
      reject = nextReject;
    });
    const attempt: OAuthAttempt<T> = {
      promise,
      resolve,
      reject,
      state: null,
      timer: null,
    };
    this.active = attempt;
    return { attempt, created: true };
  }

  setTimer(attempt: OAuthAttempt<T>, timer: ReturnType<typeof setTimeout>): boolean {
    if (this.active !== attempt) {
      clearTimeout(timer);
      return false;
    }
    attempt.timer = timer;
    return true;
  }

  bindState(attempt: OAuthAttempt<T>, state: string): boolean {
    if (this.active !== attempt || attempt.state !== null || state.length === 0) return false;
    attempt.state = state;
    return true;
  }

  claimCurrent(state: string): OAuthAttempt<T> | null {
    if (!this.active || this.active.state !== state) return null;
    return this.takeCurrent();
  }

  takeCurrent(): OAuthAttempt<T> | null {
    const attempt = this.active;
    if (!attempt) return null;
    this.active = null;
    attempt.onFinish?.();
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
