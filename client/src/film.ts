/** What is done to the PS3's large pictures before they are made larger, at their own size, on the graphics chip:
 *
 *  - CALM: once a second the PS3 sends a whole picture, and all of it changes a little then: a pulse. Where a place stands
 *    still, only a part of what is new counts.
 *  - SMOOTH: soft backgrounds come in steps. Where all is nearly the same around a point, it gets their middle.
 *  - BETWEEN: a picture between two others. The PS3 tells of each place where it was in the picture before, so things are
 *    drawn half the way, not faded. Where that does not fit what is seen, places beside are asked, then none.
 *    Tried on what a real PS3 sent (2026-12-27), every second picture left out and drawn: against the real one 4.5 dB
 *    better than the one before once more, up to 10 where the menu moves, and letters stay whole.
 */
const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp isampler2D;
out vec4 o;
uniform ivec2 maxp; // size of the pictures - 1
vec3 at(sampler2D t, ivec2 q) { return texelFetch(t, clamp(q, ivec2(0), maxp), 0).rgb; }
float most(vec3 c) { return max(c.r, max(c.g, c.b)); }
`;

export const CALM = `${HEAD}
uniform sampler2D t; // the new picture
uniform sampler2D before; // what this made of the one before
uniform float known; // 0: there is none
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  vec3 c = at(t, q);
  if (known > 0.0) {
    float far = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) far = max(far, most(abs(at(t, q + ivec2(x, y)) - at(before, q + ivec2(x, y)))));
    c = mix(c, at(before, q), 0.85 * (1.0 - smoothstep(3.0 / 255.0, 10.0 / 255.0, far)));
  }
  o = vec4(c, 1.0);
}`;

export const SMOOTH = `${HEAD}
uniform sampler2D t;
float chance(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  vec3 c = at(t, q);
  float turn = 6.2831853 * chance(gl_FragCoord.xy);
  for (int n = 1; n <= 3; n++) {
    float far = float(n) * 6.0 * (0.4 + 0.6 * chance(gl_FragCoord.yx + float(n) * 17.0));
    ivec2 d = ivec2(round(far * vec2(cos(turn), sin(turn))));
    ivec2 e = ivec2(-d.y, d.x);
    vec3 p0 = at(t, q + d), p1 = at(t, q - d), p2 = at(t, q + e), p3 = at(t, q - e);
    // All four near it, or it is an edge.
    float off = max(max(most(abs(p0 - c)), most(abs(p1 - c))), max(most(abs(p2 - c)), most(abs(p3 - c))));
    c = mix((p0 + p1 + p2 + p3) * 0.25, c, smoothstep(2.0 / 255.0, 5.0 / 255.0, off));
    turn += 2.4;
  }
  o = vec4(c, 1.0);
}`;

export const BETWEEN = `${HEAD}
uniform sampler2D before;
uniform sampler2D t;
uniform isampler2D moves; // of each 8 x 8 points of the new picture: how far away they were before, in half points
uniform float when; // 0: the one before, 1: the new one
vec3 soft(sampler2D s, vec2 p) { return texture(s, (p + 0.5) / vec2(maxp + 1)).rgb; }
vec2 moved(vec2 p) { return vec2(texelFetch(moves, clamp(ivec2(floor(p / 8.0)), ivec2(0), textureSize(moves, 0) - 1), 0).xy) * 0.5; }
float misfit(vec2 p, vec2 m) {
  float all = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 q = p + 3.0 * vec2(x, y);
    vec3 d = abs(soft(before, q + m * when) - soft(t, q - m * (1.0 - when)));
    all += d.r + d.g + d.b;
  }
  return all / 75.0;
}
void main() {
  vec2 p = floor(gl_FragCoord.xy);
  // Standing still is right for most, and wins when nothing is clearly better.
  vec2 best = vec2(0.0);
  float still = misfit(p, best);
  float least = still * 0.5 - 0.001;
  if (still > 0.004) {
    vec2 here = moved(p);
    vec2 all[9] = vec2[9](here, moved(p - here * (1.0 - when)), moved(p + vec2(8, 0)), moved(p - vec2(8, 0)), moved(p + vec2(0, 8)), moved(p - vec2(0, 8)),
      moved(p + vec2(12, 12)), moved(p - vec2(12, 12)), moved(p + here * when));
    for (int n = 0; n < 9; n++) {
      float bad = misfit(p, all[n]) + (n == 0 ? 0.0 : 0.001);
      if (bad < least) { least = bad; best = all[n]; }
    }
  }
  vec3 was = soft(before, p + best * when), is = soft(t, p - best * (1.0 - when));
  o = vec4(mix(was, is, when), 1.0);
}`;

/** From the last picture before a hole to the first one after it. */
export const BLEND = `${HEAD}
uniform sampler2D before;
uniform sampler2D t;
uniform float when;
void main() {
  ivec2 q = ivec2(gl_FragCoord.xy);
  o = vec4(mix(at(before, q), at(t, q), when), 1.0);
}`;

/** When to show what: a picture comes 30 times a second, a screen shows 60 or more. */
export class Beat {
  private last = 0;
  /** Milliseconds from one picture to the next, as they come. */
  every = 1000 / 30;

  /** A picture came. False: the one before is too long ago to draw something between them. */
  came(now: number): boolean {
    const gap = now - this.last;
    this.last = now;
    if (gap < 12 || gap > 90) return false;
    this.every += (Math.min(50, Math.max(25, gap)) - this.every) * 0.1;
    return true;
  }

  quiet(now: number) {
    return now - this.last > 600;
  }

  /** How far the way to the newest picture is at this moment: 1 is there. `steps`: how many to show for each that comes. */
  place(now: number, steps: number): number {
    const n = Math.floor(((now - this.last) / this.every) * steps + 0.25) + 1;
    return Math.min(1, n / steps);
  }
}
