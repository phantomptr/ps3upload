export class RpRing {
  constructor(cap: number, rate: number);
  setTarget(samples: number): void;
  push(planes: Float32Array[], scale: number): void;
  pull(out: Float32Array[], length: number): void;
  stats(): { ms: number; under: number };
}
