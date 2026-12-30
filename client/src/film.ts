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

/** Milliseconds from one of the PS3's pictures to the next. */
export const FRAME = 1001 / 30;
/** The film is never less than this behind the newest picture that could be here: what comes 30 times a second is a moment old. */
const BEHIND = 26;
/** The film runs so much slower or faster, at most. */
const SLOWEST = 0.62;
const FASTEST = 1.45;
/** This far behind it does not hurry any more: it goes on where it should be. */
const LOST = 250;
/** Held for longer, something is played with; shorter it is a tap, as in the menu. */
const TAP = 500;
const AFTER_TAP = 1200;

/** Which moment of the PS3's film is shown when.
 *
 *  Once a second the PS3 sends a whole picture, of 20 to 80 KB. Over its Wi-Fi that takes up to a tenth of a second and more, and what comes
 *  after it waits. Shown as they come, the pictures stand still once a second and jump after it. So the film runs a little behind,
 *  most of all where the next whole picture is due: slower on the way there, faster after it. How much that takes, the last
 *  whole pictures tell; over a cable it is next to nothing.
 *  Worked out from when a real PS3's pictures of 80 KB came over Wi-Fi (2026-12-30): 1.1 stops a second became 0.3, for 60 ms. After a tap it runs with as little
 *  delay as it can: then the answer counts. */
export class Flow {
  /** When pictures came, against the PS3's clock: the quickest of the last seconds is the way without any waiting. */
  private ways: { at: number; way: number }[] = [];
  private way = 0;
  /** The time of the last picture that came. */
  private last: number | null = null;
  private moment: number | null = null;
  private turned = 0;
  /** The last whole picture, how far they are apart, and how late they come. */
  private whole: number | null = null;
  private every = 1000;
  private late = 60;
  private held = false;
  private heldFrom = 0;
  private touched = -Infinity;
  /** What was held last was no tap. */
  private long = false;
  /** The last answer of `at` left something out. */
  jumped = false;

  /** A picture came. Answers its time: the PS3 counts in steps of 21 ms, which would make its even pictures uneven. `fresh`: of a
   *  new session, whose clock has nothing to do with the one before. */
  came(now: number, clock: number, whole: boolean, fresh: boolean): number {
    const step = this.last === null ? 0 : clock - this.last;
    const anew = fresh || this.last === null || step < -100 || step > 2000;
    let time = clock;
    if (anew) {
      this.ways = [];
      this.whole = this.moment = null;
    } else {
      time = this.last! + FRAME * Math.max(1, Math.round(step / FRAME));
      time += (clock - time) * 0.05;
    }
    this.last = time;
    this.ways = [...this.ways.filter((w) => now - w.at < 4000), { at: now, way: now - time }];
    this.way = Math.min(...this.ways.map((w) => w.way));
    if (whole) {
      if (this.whole !== null && time - this.whole > 300) this.every = Math.min(2500, time - this.whole);
      this.whole = time;
      if (!anew) {
        const late = Math.min(200, now - time - this.way);
        this.late += (late - this.late) * (late > this.late ? 0.35 : 0.15);
      }
    }
    return time;
  }

  /** Something is held on the controller, or nothing any more. */
  press(now: number, held: boolean) {
    if (held && !this.held) this.heldFrom = now;
    if (!held && this.held) this.long = now - this.heldFrom > TAP;
    this.held = held;
    this.touched = now;
  }
  private quick(now: number) {
    return this.held ? now - this.heldFrom <= TAP : !this.long && now - this.touched < AFTER_TAP;
  }

  /** The moment to show now. `newest`: the time of the last picture there is. */
  at(now: number, newest: number): number {
    const gone = Math.min(100, now - this.turned);
    this.turned = now;
    this.jumped = false;
    if (this.moment === null) return (this.moment = newest);
    let [behind, slower] = [BEHIND, 0];
    if (this.whole !== null && !this.quick(now)) {
      const more = Math.max(0, this.late + FRAME - BEHIND);
      const since = (((this.moment - this.whole) % this.every) + this.every) % this.every;
      const [before, after] = [this.every * 0.5, this.every * 0.4];
      if (this.every - since < before) [behind, slower] = [BEHIND + more * (1 - (this.every - since) / before), more / before];
      else if (since < after) [behind, slower] = [BEHIND + more * (1 - since / after), -more / after];
    }
    const off = now - this.way - behind - this.moment;
    this.jumped = off > LOST;
    this.moment += this.jumped ? off : gone * Math.min(FASTEST, Math.max(SLOWEST, 1 - slower + off / 100));
    return (this.moment = Math.min(newest, this.moment));
  }
}
