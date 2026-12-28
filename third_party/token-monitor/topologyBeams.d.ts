export function createTopologyBeamRenderer(canvas: HTMLCanvasElement, options: {
  paused: () => boolean
  edgeAlpha: (id: string) => number
}): {
  update(edges: {
    id: string
    p1: { x: number; y: number }
    p2: { x: number; y: number }
    color: string
    width: number
    rate: number
    delay: number
    vis: number
  }[], view: { width: number; height: number; dpr: number; durationMs: number; dark: boolean }): void
  stop(clear?: boolean): void
  destroy(): void
}
