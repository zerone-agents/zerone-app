interface DestroyableViewer { destroy(): void }

/** Cancels stale async viewer loads and ensures every mounted viewer is destroyed. */
export class PreviewViewerLifecycle {
  private generation = 0;
  private viewer: DestroyableViewer | null = null;

  async replace(create: (isCurrent: () => boolean) => Promise<DestroyableViewer | null>): Promise<void> {
    const ticket = ++this.generation;
    this.viewer?.destroy();
    this.viewer = null;
    let viewer: DestroyableViewer | null;
    try {
      viewer = await create(() => ticket === this.generation);
    } catch (error) {
      if (ticket !== this.generation) return;
      throw error;
    }
    if (!viewer) return;
    if (ticket !== this.generation) viewer.destroy();
    else this.viewer = viewer;
  }

  destroy(): void {
    this.generation++;
    this.viewer?.destroy();
    this.viewer = null;
  }
}
