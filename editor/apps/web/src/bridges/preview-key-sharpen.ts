import type { Effect } from "@openreel/core";

export type PreviewKeySource = ImageBitmap | OffscreenCanvas | HTMLCanvasElement;

const VERTEX = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D source;
uniform highp sampler2D straight;
uniform vec3 key;
uniform highp usampler2D edge;
uniform ivec2 bounds;
uniform float sharpen;

// 48-bit fixed-point matches CPU quantization even very close to ties.
// Divide by two for spill, which uses twice the channel excess.
uint quantized(uint value, uint hi, uint lo, uint shift, uint parity) {
  uint tail = value * lo;
  uint mid = value * (hi & 65535u) + (tail >> 16u);
  uint top = value * (hi >> 16u) + (mid >> 16u);
  uint halfUnit = 1u << (shift - 1u);
  uint rounded = (top + halfUnit) >> shift;
  if (parity < 2u && (top & ((1u << shift) - 1u)) == halfUnit &&
      ((mid | tail) & 65535u) == 0u && (rounded & 1u) != parity) rounded--;
  return rounded;
}
out vec4 color;

// Canvas2D stores premultiplied bytes, but both CPU effects operate on
// straight RGBA bytes. Quantize at the same boundary between the effects.
vec3 unpremul(vec3 rgb, float alpha) {
  if (alpha == 255.0) return rgb;
  ivec3 c = ivec3(rgb);
  int a = int(alpha);
  return roundEven(255.0 * vec3(
    texelFetch(straight, ivec2(c.r, a), 0).r,
    texelFetch(straight, ivec2(c.g, a), 0).r,
    texelFetch(straight, ivec2(c.b, a), 0).r));
}
vec4 keyed(ivec2 pos) {
  vec4 s = roundEven(texelFetch(source, pos, 0) * 255.0);
  vec3 rgb = unpremul(s.rgb, s.a);
  vec3 diff = rgb - key;
  int index = int(dot(diff, diff)) - bounds.x;
  if (index < 0) return vec4(0.0);
  if (index >= bounds.y) return vec4(rgb, s.a);
  uvec4 e = texelFetch(edge, ivec2(index & 511, index >> 9), 0);
  int ch = key.g >= key.r && key.g >= key.b ? 1 : key.b >= key.r ? 2 : 0;
  float excess = max(0.0, rgb[ch] * 2.0 - rgb[(ch + 1) % 3] - rgb[(ch + 2) % 3]);
  rgb[ch] -= float(quantized(uint(excess), e.b, e.a, 17u, uint(rgb[ch]) & 1u));
  float alpha = float(quantized(uint(s.a), e.r, e.g, 16u, 2u));
  return vec4(unpremul(roundEven(rgb * alpha / 255.0), alpha), alpha);
}
void main() {
  ivec2 size = textureSize(source, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  p.y = size.y - 1 - p.y;
  vec4 c = keyed(p);
  if (c.a > 0.0 && sharpen != 0.0 && p.x > 0 && p.x < size.x - 1 && p.y > 0 && p.y < size.y - 1) {
    vec3 taps = keyed(p + ivec2(0,-1)).rgb + keyed(p + ivec2(-1,0)).rgb +
                keyed(p + ivec2(1,0)).rgb + keyed(p + ivec2(0,1)).rgb;
    c.rgb = clamp(roundEven(c.rgb + sharpen * (c.rgb * 4.0 - taps)), 0.0, 255.0);
  }
  color = vec4(roundEven(c.rgb * c.a / 255.0), c.a) / 255.0;
}`;

// Match the byte round trip of Canvas2D's float32 unpremultiplication,
// including ties. Build once from numbers, without reading a canvas.
function straightBytes(): Uint8Array {
  const bytes = new Uint8ClampedArray(256 * 256);
  const f = Math.fround;
  const unit = f(1 / 255);
  for (let a = 1; a <= 255; a++) {
    const inv = f(1 / f(a * unit));
    for (let v = 0; v <= a; v++) {
      bytes[a * 256 + v] = f(255 * f(f(v * unit) * inv));
    }
  }
  return new Uint8Array(bytes.buffer);
}

function createPipeline(canvas: OffscreenCanvas) {
  const context = canvas.getContext("webgl2", {
    alpha: true, premultipliedAlpha: true, antialias: false,
    depth: false, stencil: false, failIfMajorPerformanceCaveat: true,
  });
  if (!context) return null;
  // A partially linked program or texture allocation can fail before a
  // pipeline exists for dispose() to clean up.
  let ready = false;
  try {
    const pipeline = initializePipeline(canvas, context);
    ready = !!pipeline;
    return pipeline;
  } finally {
    if (!ready && !context.isContextLost()) context.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function initializePipeline(canvas: OffscreenCanvas, gl: WebGL2RenderingContext) {
  const debug = gl.getExtension("WEBGL_debug_renderer_info");
  if (debug && /SwiftShader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL))) return null;
  const program = gl.createProgram();
  if (!program) return null;
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("Missing preview shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  };
  attach(gl.VERTEX_SHADER, VERTEX);
  attach(gl.FRAGMENT_SHADER, FRAGMENT);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  gl.disable(gl.DITHER);
  const bind = (name: string, unit: number) => {
    const texture = gl.createTexture();
    if (!texture) throw new Error("Missing preview texture");
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program, name), unit);
    return texture;
  };
  const edge = bind("edge", 2);
  const straight = bind("straight", 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, straightBytes());
  const source = bind("source", 0);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const key = gl.getUniformLocation(program, "key");
  const sharpen = gl.getUniformLocation(program, "sharpen");
  const bounds = gl.getUniformLocation(program, "bounds");
  // For byte-valued keys the squared distance is an integer. Store only
  // the soft fringe. Threshold, spill and alpha are evaluated once in JS
  // double precision and reused across frames, instead of rounding the
  // distance in the fragment shader at each of the five sharpen taps.
  let previous: [number, number, number] | undefined;
  function updateEdge(tolerance: number, softness: number, spill: number) {
    if (previous && previous[0] === tolerance && previous[1] === softness && previous[2] === spill) return;
    previous = [tolerance, softness, spill];
    const lo = tolerance * 441.67 - softness * 441.67;
    const hi = tolerance * 441.67 + softness * 441.67;
    // CPU compares sqrt(d²) directly. Squaring its threshold can move an
    // exact match to the opaque side, e.g. sqrt(3)² < 3 in double precision.
    let first = lo < 0 ? 0 : Math.floor(lo * lo) + 1;
    if (Math.sqrt(first) <= lo) first++;
    else if (first > 0 && Math.sqrt(first - 1) > lo) first--;
    const count = hi <= lo ? 0 : Math.max(0, Math.min(195076, Math.ceil(hi * hi)) - first);
    const rows = Math.max(1, Math.ceil(count / 512));
    const table = new Uint32Array(rows * 512 * 4);
    for (let i = 0; i < count; i++) {
      const t = (Math.sqrt(i + first) - lo) / (hi - lo);
      const alpha = t * t * (3 - 2 * t);
      const a = Math.min(2 ** 48 - 1, Math.round(alpha * 2 ** 48));
      const b = Math.min(2 ** 48 - 1, Math.round(spill * (1 - alpha) * 2 ** 48));
      table[i * 4] = a / 65536;
      table[i * 4 + 1] = a & 65535;
      table[i * 4 + 2] = b / 65536;
      table[i * 4 + 3] = b & 65535;
    }
    gl.activeTexture(gl.TEXTURE2);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 512, rows, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, table);
    gl.uniform2i(bounds, first, count);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
  }
  const max = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  return { canvas, gl, program, source, straight, key, sharpen, updateEdge, edge, max };
}

// The caller must draw the result synchronously, before the next frame.
export class PreviewKeySharpen {
  private pipeline?: ReturnType<typeof createPipeline>;

  render(source: PreviewKeySource, effects: readonly Effect[]): OffscreenCanvas | null {
    if (this.pipeline === null || typeof OffscreenCanvas === "undefined" ||
        effects[0]?.type !== "chromaKey" || !effects[0].enabled ||
        (effects.length !== 1 && (effects.length !== 2 || effects[1].type !== "sharpen" || !effects[1].enabled))) return null;
    const { keyColor, tolerance = 0.3, edgeSoftness = 0.1, spillSuppression = 0 } = effects[0].params;
    const { r, g, b } = (keyColor || { r: 0, g: 1, b: 0 }) as { r: number; g: number; b: number };
    const amount = effects[1]?.params.amount ?? 0;
    if (typeof amount !== "number" || !Number.isFinite(amount) ||
        typeof tolerance !== "number" || typeof edgeSoftness !== "number" || typeof spillSuppression !== "number" ||
        ![r, g, b, tolerance, edgeSoftness, spillSuppression].every(x => Number.isFinite(x) && x >= 0 && x <= 1)) return null;
    // An arbitrary floating-point picker value cannot index this table.
    if (![r, g, b].every(x => Number.isInteger(x * 255))) return null;
    const width = source.width;
    const height = source.height;
    if (!width || !height) return null;
    try {
      const initial = this.pipeline === undefined;
      if (initial) this.pipeline = createPipeline(new OffscreenCanvas(width, height));
      if (!this.pipeline) return null;
      const { gl, canvas, key, sharpen, updateEdge, max } = this.pipeline;
      if (width > max || height > max) return null;
      if (gl.isContextLost()) {
        this.dispose();
        return null;
      }
      const resized = initial || canvas.width !== width || canvas.height !== height;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      if (resized && (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height)) {
        this.dispose();
        return null;
      }
      gl.viewport(0, 0, width, height);
      gl.uniform3f(key, r * 255, g * 255, b * 255);
      gl.uniform1f(sharpen, amount / 100);
      updateEdge(tolerance, edgeSoftness, spillSuppression);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Only synchronize on allocation changes, never on every frame.
      if (gl.isContextLost() || (resized && gl.getError() !== gl.NO_ERROR)) {
        this.dispose();
        return null;
      }
      return canvas;
    } catch {
      this.dispose();
      return null;
    }
  }

  // Each layer needs its own output before the next draw reuses this surface.
  // The decoder retains the source, even when it is an OffscreenCanvas.
  renderBitmap(source: PreviewKeySource, effects: readonly Effect[]): ImageBitmap | null {
    const canvas = this.render(source, effects);
    if (!canvas) return null;
    try {
      const result = canvas.transferToImageBitmap();
      if (result.width === source.width && result.height === source.height &&
          !this.pipeline?.gl.isContextLost()) return result;
      result.close();
    } catch {
      // A failed transfer leaves the caller's source available for Canvas2D.
    }
    this.dispose();
    return null;
  }

  dispose(): void {
    // Don't try to recompile a failed pipeline on every frame.
    const pipeline = this.pipeline;
    this.pipeline = null;
    if (pipeline && !pipeline.gl.isContextLost()) {
      const { gl, source, straight, edge, program } = pipeline;
      gl.deleteTexture(source);
      gl.deleteTexture(straight);
      gl.deleteTexture(edge);
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  }
}
