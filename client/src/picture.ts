/** Makes the PS3's small picture (864 x 480, in some games 480 x 272, the menu's 640 x 360) fit for a large screen, on this device's graphics
 *  chip (WebGL 2), as each picture is drawn.
 *
 *  - `smart`: a small neural network doubles it, once or twice (Anime4K's upscaler, shaders/upscale.glsl; MIT, bloc97,
 *    LICENSES/Anime4K-MIT.txt). It was made for drawings: letters and icons get clean edges.
 *  - `sharp`: AMD FidelityFX Super Resolution 1, as in PS5Upload (EASU and RCAS from ffx_fsr1.h; MIT, Advanced Micro
 *    Devices, LICENSES/FidelityFX-FSR-MIT.txt).
 *  - `off`: as it comes; the browser makes it larger.
 */
import { BETWEEN, BLEND, CALM, Flow, FRAME, SMOOTH } from "./film";
import type { MenuPicture } from "./menu";
import network from "./shaders/upscale.glsl?raw";

/** `pixels`: as it comes, and every point with hard edges. */
export type Enhance = "smart" | "sharp" | "off" | "pixels";
/** All of the picture, no black beside it (something is cut off), or pulled to the window's shape. */
export type Fit = "fit" | "fill" | "stretch";
export interface Look {
  enhance: Enhance;
  /** 0 to 100. */
  sharpen: number;
  /** -50 to 50; 0: as it comes. */
  brightness: number;
  contrast: number;
  colour: number;
  /** Pictures of our own between those of the PS3. */
  motion: boolean;
  fit: Fit;
  /** The left half as the PS3 sent it, to see what this does. Not kept. */
  compare?: boolean;
}
export const PLAIN: Look = { enhance: "smart", sharpen: 40, brightness: 0, contrast: 0, colour: 0, motion: true, fit: "fit" };

const KEY = "ps3upload.look";
/** What was chosen last; anything odd is as at first. */
export function readLook(raw: string | null): Look {
  let was: Partial<Record<keyof Look, unknown>> = {};
  try {
    was = (JSON.parse(raw ?? "{}") as typeof was | null) ?? {};
  } catch {
    // Not ours.
  }
  const number = (key: "sharpen" | "brightness" | "contrast" | "colour", from: number, to: number) => {
    const n = was[key];
    return typeof n === "number" && Number.isFinite(n) ? Math.min(to, Math.max(from, Math.round(n))) : PLAIN[key];
  };
  return {
    enhance: (["smart", "sharp", "off", "pixels"] as const).find((e) => e === was.enhance) ?? PLAIN.enhance,
    sharpen: number("sharpen", 0, 100),
    brightness: number("brightness", -50, 50),
    contrast: number("contrast", -50, 50),
    colour: number("colour", -50, 50),
    fit: (["fit", "fill", "stretch"] as const).find((f) => f === was.fit) ?? PLAIN.fit,
    motion: typeof was.motion === "boolean" ? was.motion : PLAIN.motion,
  };
}
export const savedLook = () => readLook(localStorage.getItem(KEY));
export const saveLook = (look: Look) => localStorage.setItem(KEY, JSON.stringify(look));

export interface Size {
  w: number;
  h: number;
}

/** Four times a side is all there is to win; the screen does the rest. */
const MOST = 4;
/** The size to draw a `from` picture in, for `box` points of the screen. Never smaller than it is, and no side longer
 *  than `longest`, which is all that this graphics chip takes. */
export function drawnSize(from: Size, box: Size, longest = Infinity): Size {
  if (isWide(from)) {
    // Its points are not square: at once in the shape it has on the screen, so that nothing pulls it once more.
    const { w } = placeIn(box, 16 / 9);
    const width = Math.max((from.h * 16) / 9, Math.min(w, from.h * MOST * (16 / 9), longest));
    return { w: Math.round(width), h: Math.round((width * 9) / 16) };
  }
  const by = Math.max(1, Math.min(MOST, box.w / from.w, box.h / from.h, longest / Math.max(from.w, from.h)));
  return { w: Math.round(from.w * by), h: Math.round(from.h * by) };
}

/** Whether these are the points of a wide screen (16 to 9), whatever their number says: the PS3's 720 x 480 and 864 x 480. */
export const isWide = ({ w, h }: Size) => h === 480 && (w === 720 || w === 864);

/** Of each 8 x 8 points of a large picture: how far away it was in the one before, across and down, in half points. */
export interface Moves {
  across: number;
  down: number;
  half: Int16Array;
}

/** Its width for a height of 1, as it is meant to be seen. */
export const shapeOf = (size: Size) => (isWide(size) ? 16 / 9 : size.w / size.h);

/** Where a picture of this shape goes in `box`. */
export function placeIn(box: Size, shape: number, fit: Fit = "fit") {
  const [narrow, wide] = [Math.min(box.w, box.h * shape), Math.max(box.w, box.h * shape)];
  const w = fit === "fit" ? narrow : fit === "fill" ? wide : box.w;
  const h = fit === "stretch" ? box.h : w / shape;
  return { left: (box.w - w) / 2, top: (box.h - h) / 2, w, h };
}

/** Milliseconds for one picture. The PS3 sends 30 a second: slower than this, and the network gets less to do. */
const TOO_SLOW = 28;
const LOOKED_AT = 45;

/** How often the network may double the picture, and how many pictures there may be for each of the PS3's: less on a device
 *  that is too slow for it. */
export class Pace {
  private readonly times: number[] = [];
  /** How many pictures are drawn for each that comes, and how many at most. */
  steps = 1;
  most = 4;
  /** How often in a row there was time for twice as many, and how often it takes: longer after each time it was wrong. */
  private easy = 0;
  private needed = 3;
  constructor(public doubles: number) {}

  /** One picture that was drawn with `doubles` took so long. `hidden`: nobody saw it. Browsers let a page that is not
   *  seen look at the clock only now and then, so that says nothing about the graphics chip. */
  took(time: number, doubles: number, hidden: boolean) {
    // Also those that were on their way when it got less to do.
    if (hidden || doubles !== this.doubles) return void (this.times.length = 0);
    this.times.push(time);
    if (this.times.length < LOOKED_AT) return;
    const middle = this.times.toSorted((a, b) => a - b)[LOOKED_AT >> 1]!;
    this.times.length = 0;
    if (middle <= TOO_SLOW / this.steps) {
      // The device was busy with something else, and is not any more.
      const room = this.most < 4 && middle <= (TOO_SLOW / (this.most * 2)) * 0.7;
      this.easy = room ? this.easy + 1 : 0;
      if (this.easy < this.needed) return;
      [this.easy, this.needed] = [0, this.needed * 4];
      this.most *= 2;
      return;
    }
    this.easy = 0;
    // Clear is worth more than smooth.
    if (this.steps > 1) this.most = this.steps = this.steps / 2;
    else if (this.doubles > 0) this.doubles -= 1;
  }
}

export interface Step {
  /** Names of the textures it reads. */
  reads: string[];
  writes: string;
  /** Its size, in sizes of the picture. */
  by: number;
  code: string;
}

/** The passes of a network in mpv's format for shaders. */
export function steps(text: string): Step[] {
  return text
    .split("//!DESC")
    .slice(1)
    .map((part) => {
      const lines = part.split("\n").slice(1);
      const words = (name: string) => lines.filter((l) => l.startsWith(`//!${name} `)).map((l) => l.slice(name.length + 4).trim());
      return {
        reads: words("BIND"),
        writes: words("SAVE")[0] ?? "MAIN",
        by: / 2 \*$/.test(words("WIDTH")[0] ?? "") ? 2 : 1,
        code: lines.filter((l) => !l.startsWith("//!")).join("\n"),
      };
    });
}

const WHOLE = `#version 300 es
in vec2 p;
out vec2 uv;
void main() {
  uv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

/** Milliseconds from the old picture to the new ones, after a hole. */
const OVER = 220;

/** What mpv gives a shader of its own, for ours. */
const stepCode = ({ reads, code }: Step) => `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 o;
${reads
  .map(
    (n) => `uniform sampler2D ${n}_raw;
uniform vec2 ${n}_size;
#define ${n}_pt (1.0 / ${n}_size)
#define ${n}_pos uv
#define ${n}_tex(at) texture(${n}_raw, at)
#define ${n}_texOff(by) texture(${n}_raw, uv + (by) / ${n}_size)`,
  )
  .join("\n")}
${code}
void main() { o = hook(); }`;

/** EASU: larger along the edges in the picture, not across them. */
const EASU = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D t;
uniform vec2 scale; // input size / output size
uniform ivec2 maxp; // input size - 1

vec3 at(ivec2 q) { return texelFetch(t, clamp(q, ivec2(0), maxp), 0).rgb; }
float luma(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

void set(inout vec2 dir, inout float len, float w, float lA, float lB, float lC, float lD, float lE) {
  float dc = lD - lC;
  float cb = lC - lB;
  float lenX = max(abs(dc), abs(cb));
  lenX = lenX > 0.0 ? 1.0 / lenX : 0.0;
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) * lenX, 0.0, 1.0);
  lenX *= lenX;
  len += lenX * w;
  float ec = lE - lC;
  float ca = lC - lA;
  float lenY = max(abs(ec), abs(ca));
  lenY = lenY > 0.0 ? 1.0 / lenY : 0.0;
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) * lenY, 0.0, 1.0);
  lenY *= lenY;
  len += lenY * w;
}

void tap(inout vec3 aC, inout float aW, vec2 off, vec2 dir, vec2 len2, float lob, float clp, vec3 c) {
  vec2 v = vec2(off.x * dir.x + off.y * dir.y, off.x * (-dir.y) + off.y * dir.x) * len2;
  float d2 = min(v.x * v.x + v.y * v.y, clp);
  float wB = 2.0 / 5.0 * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = 25.0 / 16.0 * wB - (25.0 / 16.0 - 1.0);
  float w = wB * wA;
  aC += c * w;
  aW += w;
}

void main() {
  vec2 pp = gl_FragCoord.xy * scale - 0.5;
  vec2 fp = floor(pp);
  pp -= fp;
  ivec2 f0 = ivec2(fp);
  //    b c
  //  e f g h
  //  i j k l
  //    n o
  vec3 b = at(f0 + ivec2(0, -1)), c = at(f0 + ivec2(1, -1));
  vec3 e = at(f0 + ivec2(-1, 0)), f = at(f0), g = at(f0 + ivec2(1, 0)), h = at(f0 + ivec2(2, 0));
  vec3 i = at(f0 + ivec2(-1, 1)), j = at(f0 + ivec2(0, 1)), k = at(f0 + ivec2(1, 1)), l = at(f0 + ivec2(2, 1));
  vec3 n = at(f0 + ivec2(0, 2)), oo = at(f0 + ivec2(1, 2));
  float bL = luma(b), cL = luma(c), eL = luma(e), fL = luma(f), gL = luma(g), hL = luma(h);
  float iL = luma(i), jL = luma(j), kL = luma(k), lL = luma(l), nL = luma(n), oL = luma(oo);

  vec2 dir = vec2(0.0);
  float len = 0.0;
  set(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
  set(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
  set(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
  set(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);

  vec2 dir2 = dir * dir;
  float dirR = dir2.x + dir2.y;
  bool zro = dirR < 1.0 / 32768.0;
  dirR = zro ? 1.0 : inversesqrt(dirR);
  dir.x = zro ? 1.0 : dir.x;
  dir *= dirR;
  len = len * 0.5;
  len *= len;
  float stretch = (dir.x * dir.x + dir.y * dir.y) / max(abs(dir.x), abs(dir.y));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  float clp = 1.0 / lob;

  vec3 aC = vec3(0.0);
  float aW = 0.0;
  tap(aC, aW, vec2(0.0, -1.0) - pp, dir, len2, lob, clp, b);
  tap(aC, aW, vec2(1.0, -1.0) - pp, dir, len2, lob, clp, c);
  tap(aC, aW, vec2(-1.0, 1.0) - pp, dir, len2, lob, clp, i);
  tap(aC, aW, vec2(0.0, 1.0) - pp, dir, len2, lob, clp, j);
  tap(aC, aW, vec2(0.0, 0.0) - pp, dir, len2, lob, clp, f);
  tap(aC, aW, vec2(-1.0, 0.0) - pp, dir, len2, lob, clp, e);
  tap(aC, aW, vec2(1.0, 1.0) - pp, dir, len2, lob, clp, k);
  tap(aC, aW, vec2(2.0, 1.0) - pp, dir, len2, lob, clp, l);
  tap(aC, aW, vec2(2.0, 0.0) - pp, dir, len2, lob, clp, h);
  tap(aC, aW, vec2(1.0, 0.0) - pp, dir, len2, lob, clp, g);
  tap(aC, aW, vec2(1.0, 2.0) - pp, dir, len2, lob, clp, oo);
  tap(aC, aW, vec2(0.0, 2.0) - pp, dir, len2, lob, clp, n);

  vec3 mn = min(min(f, g), min(j, k));
  vec3 mx = max(max(f, g), max(j, k));
  o = vec4(clamp(aC / aW, mn, mx), 1.0);
}`;

/** RCAS: as sharp as goes without new edges. The last pass, onto the canvas. */
const RCAS = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D t;
uniform ivec2 maxp;
uniform float sharp; // exp2(-stops); 0: leaves it as it is
uniform vec3 tone; // brightness, contrast, colour
uniform sampler2D raw; // as the PS3 sent it, at its own size
uniform float middle; // left of this the picture as it came is shown; below 0: nowhere
uniform float real; // 1: the alpha says how much of it are the PS3's own points, which need little of this

vec3 at(ivec2 q) { return texelFetch(t, clamp(q, ivec2(0), maxp), 0).rgb; }
float luma(vec3 c) { return c.b * 0.5 + (c.r * 0.5 + c.g); }

void main() {
  if (gl_FragCoord.x < middle + 1.5) {
    vec3 was = texture(raw, vec2(gl_FragCoord.x, float(maxp.y + 1) - gl_FragCoord.y) / vec2(maxp + 1)).rgb;
    o = vec4(gl_FragCoord.x > middle - 1.5 ? vec3(1.0) : was, 1.0);
    return;
  }
  // Rows count from the top in every texture here, and from the bottom on the canvas.
  ivec2 q = ivec2(int(gl_FragCoord.x), maxp.y - int(gl_FragCoord.y));
  //   b
  // d e f
  //   h
  vec3 b = at(q + ivec2(0, -1)), d = at(q + ivec2(-1, 0)), e = at(q);
  vec3 f = at(q + ivec2(1, 0)), h = at(q + ivec2(0, 1));
  float bL = luma(b), dL = luma(d), eL = luma(e), fL = luma(f), hL = luma(h);
  float nz = 0.25 * (bL + dL + fL + hL) - eL;
  float range = max(max(max(bL, dL), max(eL, fL)), hL) - min(min(min(bL, dL), min(eL, fL)), hL);
  nz = range > 0.0 ? clamp(abs(nz) / range, 0.0, 1.0) : 0.0;
  nz = -0.5 * nz + 1.0;
  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));
  vec3 hitMin = mn4 / max(4.0 * mx4, vec3(1.0 / 32768.0));
  vec3 hitMax = (1.0 - mx4) / min(4.0 * mn4 - 4.0, vec3(-1.0 / 32768.0));
  vec3 lobeRGB = max(-hitMin, hitMax);
  float lobe = max(-(0.25 - 1.0 / 16.0), min(max(max(lobeRGB.r, lobeRGB.g), lobeRGB.b), 0.0)) * sharp;
  lobe *= nz * (1.0 - 0.75 * real * texelFetch(t, clamp(q, ivec2(0), maxp), 0).a);
  float rcpL = 1.0 / (4.0 * lobe + 1.0);
  vec3 c = clamp((lobe * (b + d + f + h) + e) * rcpL, 0.0, 1.0);
  c = (c - 0.5) * tone.y + 0.5 + tone.x;
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, tone.z);
  // Half a step of noise that stands still: the dark, soft waves behind the menu show no edges then.
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  o = vec4(clamp(c + grain / 255.0, 0.0, 1.0), 1.0);
}`;

/** The menu: its fine points where it stands still, the enlarged coarse picture elsewhere. How still goes along in `a`. */
const SETTLE = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
uniform sampler2D t;
uniform sampler2D fine;
uniform sampler2D still;
uniform vec2 shift; // of the coarse points, in sizes of the picture
void main() {
  // Never more than the place itself has: beside a still one there may be old points.
  float here = texelFetch(still, ivec2(uv * vec2(textureSize(still, 0))), 0).r;
  float sure = smoothstep(0.35, 1.0, min(here, texture(still, uv).r));
  o = vec4(mix(texture(t, uv - shift).rgb, texture(fine, uv).rgb, sure), sure);
}`;

interface Texture extends Size {
  tex: WebGLTexture;
  frame: WebGLFramebuffer;
  fine: boolean;
}

interface Program {
  program: WebGLProgram;
  at: (name: string) => WebGLUniformLocation | null;
}

/** Draws onto one canvas. Throws where there is no WebGL 2. */
export class Painter {
  private readonly gl: WebGL2RenderingContext;
  private readonly input: WebGLTexture;
  private readonly textures = new Map<string, Texture>();
  private readonly programs = new Map<string, Program>();
  private readonly net = steps(network);
  private readonly fine: WebGLTexture;
  private readonly still: WebGLTexture;
  private readonly moves: WebGLTexture;
  private readonly floats: boolean;
  readonly pace: Pace;
  private readonly longest: number;

  constructor(readonly canvas: HTMLCanvasElement) {
    // The drawing stays, for "Save this picture".
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error("no WebGL 2");
    this.gl = gl;
    // The network counts with numbers below 0 and above 1.
    this.floats = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_middlefloat"));
    this.pace = new Pace(this.floats ? 2 : 0);
    this.longest = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.input = this.texture(gl.LINEAR);
    this.fine = this.texture(gl.LINEAR);
    this.still = this.texture(gl.LINEAR);
    this.moves = this.texture(gl.NEAREST);
  }

  get lost() {
    return this.gl.isContextLost();
  }

  /** Whether this device is fast enough for the network, as far as is known. */
  get smart() {
    return this.pace.doubles > 0;
  }

  /** The names of the last two large pictures, as `calm` left them: the newest first. */
  private film = ["calm0", "calm1"];
  private filmed: Size = { w: 0, h: 0 };
  /** Since when the picture from before a hole goes over into the new ones. 0: not now. */
  private holds = 0;

  get holding() {
    return this.holds > 0;
  }

  /** A large picture came. `moves`: for `between`. */
  take(picture: TexImageSource, size: Size, moves: Moves | null, hole = false) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.input);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    const known = this.filmed.w === size.w && this.filmed.h === size.h;
    if (hole && known) {
      const last = this.textures.get(this.film[0]!)!.tex;
      this.pass("held", size, BLEND, { before: last, t: last }, { when: 1 });
      this.holds = performance.now();
    } else if (!known) this.holds = 0;
    this.filmed = { ...size };
    this.film.reverse();
    this.pass(this.film[0]!, size, CALM, { t: this.input, before: known ? this.textures.get(this.film[1]!)!.tex : this.input }, { known: known ? 1 : 0 }, true);
    if (moves) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.moves);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16I, moves.across, moves.down, 0, gl.RG_INTEGER, gl.SHORT, moves.half);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    }
  }

  /** The newest large picture, or with `when` below 1 one on the way to it. */
  play(when: number, box: Size, look: Look) {
    const size = this.filmed;
    const [now, before] = this.film.map((name) => this.textures.get(name)?.tex);
    if (!now) return;
    let shown: WebGLTexture = now;
    if (when < 1 && before) shown = this.pass("between", size, BETWEEN, { before, t: now, moves: this.moves }, { when }).tex;
    if (this.holds) {
      const gone = (performance.now() - this.holds) / OVER;
      if (gone >= 1) this.holds = 0;
      else shown = this.pass("over", size, BLEND, { before: this.textures.get("held")!.tex, t: shown }, { when: gone * gone * (3 - 2 * gone) }).tex;
    }
    const raw = shown;
    if (look.enhance === "smart" || look.enhance === "sharp") shown = this.pass("smooth", size, SMOOTH, { t: shown }, {}).tex;
    this.enlarge(shown, size, box, look, undefined, raw);
  }

  /** One shader at the picture's own size. */
  private pass(to: string, size: Size, code: string, reads: Record<string, WebGLTexture>, numbers: Record<string, number>, fine = false) {
    const { gl } = this;
    // The small ones after the point stay: a little new each time would else be nothing.
    const out = this.into(to, size, fine && this.floats, true);
    const { program, at } = this.program(code, code);
    gl.useProgram(program);
    Object.entries(reads).forEach(([name, tex], unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(at(name), unit);
    });
    gl.uniform2i(at("maxp"), size.w - 1, size.h - 1);
    for (const [name, value] of Object.entries(numbers)) gl.uniform1f(at(name), value);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE0);
    return out;
  }

  /** `menu`: `picture` is its coarse one, and it has the fine points too. */
  draw(picture: TexImageSource, from: Size, box: Size, look: Look, menu?: MenuPicture) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.input);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    this.enlarge(this.input, from, box, look, menu);
  }

  private enlarge(input: WebGLTexture, from: Size, box: Size, look: Look, menu?: MenuPicture, raw = input) {
    const { gl, pace } = this;
    const start = performance.now();
    const hidden = document.hidden;
    const plain = look.enhance === "off" || look.enhance === "pixels";
    const out = plain ? from : drawnSize(from, box, this.longest);
    let now: { tex: WebGLTexture } & Size = { tex: input, ...from };
    if (look.enhance === "smart") {
      const most = this.longest / 2;
      for (let n = 0; n < pace.doubles && out.w > now.w * 1.15 && Math.max(now.w, now.h) <= most; n++) {
        try {
          now = this.double(now, n);
        } catch {
          // A part of the network that this device does not take. The other way still works.
          pace.doubles = 0;
          gl.activeTexture(gl.TEXTURE0);
        }
      }
    }
    // EASU is good for twice the size at a time.
    for (let n = 0; !plain && (out.w > now.w * 1.02 || (n === 0 && out.h !== now.h && out.w >= now.w)); n++) {
      const to = out.w > now.w * 2.2 ? { w: now.w * 2, h: now.h * 2 } : out;
      now = this.easu(now, to, `easu${n}`);
    }
    if (menu && menu.step > 1) now = this.settle(now, menu);
    if (this.canvas.width !== now.w || this.canvas.height !== now.h) {
      this.canvas.width = now.w;
      this.canvas.height = now.h;
    }
    const { program, at } = this.program("rcas", RCAS);
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, now.w, now.h);
    gl.bindTexture(gl.TEXTURE_2D, now.tex);
    gl.uniform1i(at("t"), 0);
    gl.uniform2i(at("maxp"), now.w - 1, now.h - 1);
    gl.uniform1f(at("sharp"), plain ? 0 : 2 ** ((look.sharpen / 100) * 2 - 2) * Math.min(1, look.sharpen / 20));
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, raw);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(at("raw"), 1);
    gl.uniform1f(at("middle"), look.compare && !plain ? Math.round(now.w / 2) : -9);
    gl.uniform1f(at("real"), menu && menu.step > 1 ? 1 : 0);
    gl.uniform3f(at("tone"), look.brightness / 100, 1 + look.contrast / 100, 1 + look.colour / 50);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (look.enhance === "smart" && pace.doubles > 0) this.time(start, hidden);
  }

  /** When the graphics chip needs too long, picture after picture, it gets less to do. */
  private time(start: number, hidden: boolean) {
    const { gl, pace } = this;
    const { doubles } = pace;
    const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!done) return;
    gl.flush();
    const look = () => {
      if (gl.isContextLost()) return;
      const state = gl.clientWaitSync(done, 0, 0);
      if (state === gl.TIMEOUT_EXPIRED && performance.now() - start < 250) return void setTimeout(look, 1);
      gl.deleteSync(done);
      pace.took(performance.now() - start, doubles, hidden || document.hidden);
    };
    setTimeout(look, 0);
  }

  /** Gives the graphics chip's memory back at once. */
  release() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private double(main: { tex: WebGLTexture } & Size, turn: number) {
    const { gl } = this;
    const named = new Map([["MAIN", main]]);
    this.net.forEach((step, i) => {
      const last = step.writes === "MAIN";
      const to = this.into(`${step.writes}${turn}`, { w: main.w * step.by, h: main.h * step.by }, !last);
      const { program, at } = this.program(`net${i}`, () => stepCode(step));
      gl.useProgram(program);
      step.reads.forEach((name, unit) => {
        const from = named.get(name)!;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, from.tex);
        gl.uniform1i(at(`${name}_raw`), unit);
        gl.uniform2f(at(`${name}_size`), from.w, from.h);
      });
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      named.set(step.writes, to);
    });
    gl.activeTexture(gl.TEXTURE0);
    return named.get("MAIN")!;
  }

  private easu(from: { tex: WebGLTexture } & Size, size: Size, name: string) {
    const { gl } = this;
    const { program, at } = this.program("easu", EASU);
    const to = this.into(name, size, false);
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, from.tex);
    gl.uniform1i(at("t"), 0);
    gl.uniform2f(at("scale"), from.w / size.w, from.h / size.h);
    gl.uniform2i(at("maxp"), from.w - 1, from.h - 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return to;
  }

  private settle(from: { tex: WebGLTexture } & Size, menu: MenuPicture) {
    const { gl } = this;
    const { program, at } = this.program("settle", SETTLE);
    const size = { w: menu.fineWidth, h: menu.fineHeight };
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.fine);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size.w, size.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, menu.fine);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.still);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, menu.width, menu.height, 0, gl.RED, gl.UNSIGNED_BYTE, menu.still);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.activeTexture(gl.TEXTURE0);
    const to = this.into("settled", size, false);
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, from.tex);
    gl.uniform1i(at("t"), 0);
    gl.uniform1i(at("fine"), 1);
    gl.uniform1i(at("still"), 2);
    gl.uniform2f(at("shift"), menu.shift[0] / size.w, menu.shift[1] / size.h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return to;
  }

  private texture(filter: number) {
    const { gl } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** A texture of this size to draw into, ready for it. */
  private into(name: string, { w, h }: Size, fine: boolean, soft = !fine): Texture {
    const { gl } = this;
    let to = this.textures.get(name);
    if (!to || to.w !== w || to.h !== h) {
      if (to) {
        gl.deleteTexture(to.tex);
        gl.deleteFramebuffer(to.frame);
      }
      to = { tex: this.texture(soft ? gl.LINEAR : gl.NEAREST), frame: gl.createFramebuffer(), w, h, fine };
      gl.texStorage2D(gl.TEXTURE_2D, 1, fine ? gl.RGBA16F : gl.RGBA8, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to.tex, 0);
      this.textures.set(name, to);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
    gl.viewport(0, 0, w, h);
    return to;
  }

  private program(name: string, code: string | (() => string)): Program {
    const known = this.programs.get(name);
    if (known) return known;
    const { gl } = this;
    const program = gl.createProgram();
    for (const [kind, text] of [
      [gl.VERTEX_SHADER, WHOLE],
      [gl.FRAGMENT_SHADER, typeof code === "string" ? code : code()],
    ] as const) {
      const shader = gl.createShader(kind)!;
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`${name}: ${gl.getShaderInfoLog(shader)}`);
      }
      gl.deleteShader(shader);
    }
    gl.bindAttribLocation(program, 0, "p");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`${name}: ${gl.getProgramInfoLog(program)}`);
    }
    const places = new Map<string, WebGLUniformLocation | null>();
    const at = (n: string) => {
      if (!places.has(n)) places.set(n, gl.getUniformLocation(program, n));
      return places.get(n)!;
    };
    const made = { program, at };
    this.programs.set(name, made);
    return made;
  }
}

/** The canvas in this size, and what draws on it. */
function context(canvas: HTMLCanvasElement, { w, h }: Size) {
  if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
  return canvas.getContext("2d");
}

/** One of the PS3's large pictures. `moves`: since the one before; null when that is not known. `used`: its memory is free again. */
export interface Shot {
  picture: ImageData;
  size: Size;
  moves: Moves | null;
  used: () => void;
}
const WAIT_AT_MOST = 12;

/** A canvas that fills `host`, and what is drawn on it. Without WebGL 2 the picture is shown as it comes. */
export class Screen {
  canvas: HTMLCanvasElement;
  private wish = savedLook();
  /** Of the last picture. */
  shape = 16 / 9;
  /** After each picture that was drawn. */
  onDrawn: (() => void) | null = null;
  private painter: Painter | null = null;
  /** In the page's points. A window that moves to a finer screen keeps this size. */
  private box: Size = { w: 0, h: 0 };
  /** For the menu without WebGL 2. */
  private layers: CanvasRenderingContext2D[] = [];
  private readonly watch: ResizeObserver;

  get look() {
    return this.wish;
  }
  set look(to: Look) {
    this.wish = to;
    this.place();
  }

  constructor(private host: HTMLElement) {
    this.canvas = this.fresh(true);
    this.watch = new ResizeObserver(() => this.measure());
    this.watch.observe(host);
    this.measure();
  }

  /** Into another place on the page, as it is. */
  into(host: HTMLElement) {
    if (host === this.host && this.canvas.parentElement === host) return;
    this.watch.disconnect();
    this.host = host;
    host.replaceChildren(this.canvas);
    this.watch.observe(host);
    this.measure();
  }

  /** False on a device that is too slow for the network, or has no WebGL 2. */
  get smart() {
    return this.painter?.smart ?? false;
  }

  /** The graphics chip does not help here: the picture is shown as it comes. */
  get plain() {
    return !this.painter;
  }

  /** Pictures drawn so far. */
  drawn = 0;
  readonly flow = new Flow();
  /** The PS3's large pictures that wait for their moment. */
  private reel: (Shot & { time: number; hole: boolean })[] = [];
  /** The times of the last two that the painter has; the newest last. */
  private times: [number, number] = [0, 0];
  private between = false;
  private shown = "";
  private drew = 0;
  private came = 0;
  private turn = 0;
  private turned = 0;
  /** Milliseconds between two pictures of this screen. */
  private refresh = 1000 / 60;

  /** One of the PS3's large pictures: it is shown when it is its turn, and what is between them comes from here. */
  film(shot: Shot, clock: number, whole: boolean, fresh: boolean) {
    this.shape = shapeOf(shot.size);
    if (this.painter?.lost) this.canvas = this.fresh(true);
    this.place();
    if (!this.painter) {
      this.show(shot.picture, shot.size);
      return void shot.used();
    }
    this.came = performance.now();
    this.reel.push({ ...shot, time: this.flow.came(this.came, clock, whole, fresh), hole: fresh || !shot.moves });
    // Nobody looks: a hidden page draws nothing.
    while (this.reel.length > WAIT_AT_MOST) {
      this.reel.shift()!.used();
      this.reel[0]!.hole = true;
    }
    if (!this.turn) this.turn = requestAnimationFrame(this.onTurn);
  }

  /** With every picture of the screen: is there another one to draw? */
  private readonly onTurn = (at: number) => {
    this.turn = 0;
    if (!this.painter) return;
    if (this.turned) {
      const gap = at - this.turned;
      if (gap > 3 && gap < 40) this.refresh += (gap - this.refresh) * 0.05;
    }
    this.turned = at;
    try {
      this.next(this.painter, performance.now());
    } catch {
      this.painter.release();
      this.canvas = this.fresh(false);
      this.reel.splice(0).forEach((shot) => shot.used());
      return;
    }
    // Nothing came for a while: it starts again with the next picture.
    if (performance.now() - this.came < 600 || this.reel.length) this.turn = requestAnimationFrame(this.onTurn);
  };

  private next(painter: Painter, now: number) {
    // Two for each of the PS3's, four on a screen that shows 120 a second.
    const { pace } = painter;
    pace.steps = this.look.motion ? Math.min(pace.most, this.refresh < 10 ? 4 : 2) : 1;
    const newest = this.reel.at(-1)?.time ?? this.times[1];
    const moment = this.look.motion ? this.flow.at(now, newest) : newest;
    let jumped = this.look.motion && this.flow.jumped;
    // A new session has a clock of its own, which may be behind the last one.
    while (this.reel[0] && (this.reel[0].hole || moment > this.times[1])) {
      const { picture, size, moves, used, time, hole } = this.reel.shift()!;
      const cut = hole || jumped;
      painter.take(picture, size, cut ? null : moves, cut);
      used();
      this.between = !cut;
      this.times = [this.times[1], time];
      jumped = false;
    }
    const [from, to] = this.times;
    const far = this.between && pace.steps > 1 ? (moment - from) / (to - from) : 1;
    const when = far > 0.95 ? 1 : Math.max(0, far);
    const shown = `${to} ${when}`;
    // A device that has no time for more on a quick screen gets every second turn.
    const rests = when < 1 && now - this.drew < FRAME / pace.steps - this.refresh / 2;
    if ((shown === this.shown || rests) && !painter.holding) return;
    painter.play(when, this.points(), this.look);
    [this.shown, this.drew] = [shown, now];
    this.drawn += 1;
    this.onDrawn?.();
  }

  show(picture: VideoFrame | ImageData, size: Size, menu?: MenuPicture) {
    this.drawn += 1;
    this.paint(picture, size, menu);
    this.onDrawn?.();
  }

  private paint(picture: VideoFrame | ImageData, size: Size, menu?: MenuPicture) {
    this.shape = shapeOf(size);
    // The graphics chip was taken away (sleep, a new driver): once more from the start.
    if (this.painter?.lost) this.canvas = this.fresh(true);
    this.place();
    if (this.painter) {
      try {
        return this.painter.draw(picture, size, this.points(), this.look, menu);
      } catch {
        // A shader this device does not take. A canvas keeps its kind, so a new one.
        this.painter.release();
        this.canvas = this.fresh(false);
        this.place();
      }
    }
    if (menu && menu.step > 1 && picture instanceof ImageData) return this.together(picture, menu);
    const g = context(this.canvas, size);
    if (picture instanceof ImageData) g?.putImageData(picture, 0, 0);
    else g?.drawImage(picture, 0, 0);
  }

  /** The menu without a graphics chip: the coarse picture where its points are this time, the fine one over it. */
  private together(coarse: ImageData, menu: MenuPicture) {
    const size = { w: menu.fineWidth, h: menu.fineHeight };
    const g = context(this.canvas, size);
    if (this.layers.length === 0) {
      this.layers = [0, 1].flatMap(() => document.createElement("canvas").getContext("2d", { willReadFrequently: true }) ?? []);
    }
    const [below, above] = this.layers;
    if (!g || !below || !above) return;
    context(below.canvas, { w: coarse.width, h: coarse.height });
    below.putImageData(coarse, 0, 0);
    context(above.canvas, size);
    above.putImageData(new ImageData(menu.seeThrough(), size.w, size.h), 0, 0);
    g.imageSmoothingQuality = "high";
    // Once in its place, so that the edges are not empty, and then moved.
    g.drawImage(below.canvas, 0, 0, size.w, size.h);
    g.drawImage(below.canvas, menu.shift[0], menu.shift[1], size.w, size.h);
    g.drawImage(above.canvas, 0, 0);
  }

  /** The picture's place on the page, in points of the screen. */
  private points(): Size {
    const { w, h } = placeIn(this.box, this.shape, this.wish.fit);
    return { w: w * devicePixelRatio, h: h * devicePixelRatio };
  }

  private place() {
    const { style } = this.canvas;
    const { left, top, w, h } = placeIn(this.box, this.shape, this.wish.fit);
    [style.left, style.top, style.width, style.height] = [left, top, w, h].map((n) => `${n}px`) as [string, string, string, string];
    style.imageRendering = this.wish.enhance === "pixels" ? "pixelated" : "";
  }

  remove() {
    cancelAnimationFrame(this.turn);
    this.watch.disconnect();
    this.painter?.release();
    this.painter = null;
    this.canvas.remove();
  }

  private measure() {
    const { clientWidth, clientHeight } = this.host;
    this.box = { w: clientWidth, h: clientHeight };
    this.place();
  }

  private fresh(graphics: boolean) {
    const canvas = document.createElement("canvas");
    canvas.className = "absolute max-w-none";
    this.painter = null;
    if (graphics) {
      try {
        this.painter = new Painter(canvas);
      } catch {
        // No WebGL 2 here.
      }
    }
    this.host.replaceChildren(canvas);
    return canvas;
  }
}
