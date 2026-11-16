/** Invalidates in-flight editor loads when the user edits or changes files. */
export class FileEditRefreshGuard {
  private generation = 0;

  begin(): number {
    return ++this.generation;
  }

  invalidate(): void {
    this.generation++;
  }

  isCurrent(ticket: number): boolean {
    return ticket === this.generation;
  }
}
