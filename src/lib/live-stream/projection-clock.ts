/** Assigned by the registry, preserved through fragments and replay. Not an SDK event field. */
export interface ProjectionClock { id: string; time: number }
interface ProjectedState { projectionClock?: ProjectionClock }
export const projectionTime = (state: ProjectedState): number => state.projectionClock?.time ?? Date.now();
export const projectionKey = (state: ProjectedState): string | number => state.projectionClock?.id ?? Date.now();
