/**
 * Algorithmic-nature pixel filters: Glyph Matrix (stepped geometric sub-pixel bitmap lattice with
 * optional organic color-preserving cloud coverage) and Subdivision (irregular vertical columns
 * partitioned into stacked cells that selectively slit-scan/extrude pixels horizontally, drop out
 * to archival paper, or stamp hairline/indexed grid guides).
 *
 * Mirrors the conventions of `printFilters.ts`:
 * - Canvas2D and WebGL fragment shaders compute the exact same pixel math.
 * - Deterministic coordinate hashing driven by the treatment `seed` (never `Math.random()`).
 * - Transparent areas stay transparent (never an opaque paper box around cut-outs or type).
 */
import { classRegistry, filters } from 'fabric'

type ImageBuffer = {
  data: Uint8ClampedArray
  width: number
  height: number
}

type WebGLUniformMap = Record<string, WebGLUniformLocation | null>

export const GLYPH_MATRIX_MODES = ['Ink', 'Color', 'Inverted'] as const
export const SUBDIVISION_GUIDES = ['Off', 'Hairlines', 'Indexed'] as const

const MAX_SUBDIVISION_COLS = 18
const MAX_SUBDIVISION_ROWS = 14

/** Warm archival paper ground (#f2f1ed) used for paper dropouts and glyph cell gutters. */
const PAPER_RGB: readonly [number, number, number] = [0.949, 0.945, 0.929]

/** 3×5 bitmap font masks for digits 0–9 (MSB = top-left, 15 bits). */
const DIGIT_MASKS = [
  31599, // 0: 111 101 101 101 111
  11415, // 1: 010 110 010 010 111
  29671, // 2: 111 001 111 100 111
  29647, // 3: 111 001 111 001 111
  23497, // 4: 101 101 111 001 001
  31183, // 5: 111 100 111 001 111
  31215, // 6: 111 100 111 101 111
  29257, // 7: 111 001 001 001 001
  31727, // 8: 111 101 111 101 111
  31695, // 9: 111 101 111 001 111
] as const

function clampIndex(value: number, length: number) {
  if (!Number.isFinite(value)) return 0
  return Math.min(length - 1, Math.max(0, Math.round(value)))
}

export function glyphMatrixMode(index: number): number {
  return clampIndex(index, GLYPH_MATRIX_MODES.length)
}

export function subdivisionGuides(index: number): number {
  return clampIndex(index, SUBDIVISION_GUIDES.length)
}

/** Map an arbitrary treatment seed into a binary fraction shared by JS and WebGL highp. */
export function seedPhase(seed: number): number {
  const n = Number.isFinite(seed) ? Math.round(seed) : 42
  return (((n % 9973) + 9973) % 9973) / 128
}

// --- Shared CPU helpers (mirrors of the GLSL prelude below) ---

function fract(value: number) {
  return value - Math.floor(value)
}

function clamp01(value: number) {
  return value < 0 ? 0 : value > 1 ? 1 : value
}

function mix(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function smoothstep(edge0: number, edge1: number, value: number) {
  if (edge0 === edge1) return value < edge0 ? 0 : 1
  const t = clamp01((value - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

// Quantize the fractional salts and seed to a binary grid. Keep the two mixing
// rounds below 2^24 so JS and highp GLSL pick the same cell boundaries and flags.
function hash12(x: number, y: number) {
  const key = Math.round(x * 128) * 73 + Math.round(y * 128) * 151
  const n = Math.floor(key / 16) % 4096
  const m = (Math.floor(n * n / 32) + key) % 4096
  return ((Math.floor(m * m / 16) + n * 37) % 4096) / 4096
}

function valueNoise(x: number, y: number) {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  let fx = x - ix
  let fy = y - iy
  fx = fx * fx * (3 - 2 * fx)
  fy = fy * fy * (3 - 2 * fy)
  const a = hash12(ix, iy)
  const b = hash12(ix + 1, iy)
  const c = hash12(ix, iy + 1)
  const d = hash12(ix + 1, iy + 1)
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
}

function patternFade(sizePx: number, lo: number, hi: number) {
  return clamp01((hi - sizePx) / (hi - lo))
}

function paperAlpha(alpha: number) {
  return smoothstep(0.75, 1, alpha)
}

function luma(r: number, g: number, b: number) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function toneContrast(value: number, contrastFrac: number) {
  return clamp01((value - 0.5) * (1 + contrastFrac * 3) + 0.5)
}

function texel(image: ImageBuffer, x: number, y: number, clear = false): [number, number, number, number] {
  let cx = Math.floor(x + 0.5)
  let cy = Math.floor(y + 0.5)
  if (cx < 0 || cy < 0 || cx >= image.width || cy >= image.height) {
    if (clear) return [0, 0, 0, 0]
    cx = Math.min(image.width - 1, Math.max(0, cx))
    cy = Math.min(image.height - 1, Math.max(0, cy))
  }
  const index = (cy * image.width + cx) * 4
  const { data } = image
  return [
    (data[index] ?? 0) / 255,
    (data[index + 1] ?? 0) / 255,
    (data[index + 2] ?? 0) / 255,
    (data[index + 3] ?? 0) / 255,
  ]
}

function darkness(pixel: readonly number[]) {
  return (1 - luma(pixel[0]!, pixel[1]!, pixel[2]!)) * pixel[3]!
}

function writeOverWhite(dest: Uint8ClampedArray, index: number, wr: number, wg: number, wb: number, a: number) {
  if (a <= 0) {
    dest[index] = 0
    dest[index + 1] = 0
    dest[index + 2] = 0
    dest[index + 3] = 0
    return
  }
  dest[index] = clamp01((wr - (1 - a)) / a) * 255
  dest[index + 1] = clamp01((wg - (1 - a)) / a) * 255
  dest[index + 2] = clamp01((wb - (1 - a)) / a) * 255
  dest[index + 3] = clamp01(a) * 255
}

// --- Glyph Matrix helpers ---

function glyphBox(d: number, radius: number, px: number) {
  return 1 - smoothstep(radius - px, radius + px, d)
}

function glyphRing(d: number, outer: number, inner: number, px: number) {
  return glyphBox(d, outer, px) * (1 - glyphBox(d, inner, px))
}

/** 6-step architectural bitmap glyph: open -> pinpoint -> dot -> hollow frame -> pinhole -> solid. */
function glyphMark(tone: number, d: number, px: number) {
  if (tone < 0.08) return 0
  if (tone < 0.22) return glyphBox(d, 0.11, px)
  if (tone < 0.38) return glyphBox(d, 0.22, px)
  if (tone < 0.56) return glyphRing(d, 0.41, 0.23, px)
  if (tone < 0.76) return glyphRing(d, 0.44, 0.13, px)
  if (tone < 0.91) return glyphBox(d, 0.45, px)
  return 1
}

function cellCloudMask(uvX: number, uvY: number, coverageFrac: number, sp: number) {
  if (coverageFrac >= 0.999) return 1
  if (coverageFrac <= 0.001) return 0
  const centerX = 0.38 + 0.24 * hash12(sp + 1.3, 7.1)
  const centerY = 0.42 + 0.2 * hash12(sp + 5.7, 19.3)
  const dx = uvX - centerX
  const dy = uvY - centerY
  const n1 = valueNoise(uvX * 3.8 + sp * 0.7 + 2.1, uvY * 3.8 + sp * 0.5 + 4.3)
  const n2 = valueNoise(uvX * 8.2 + sp * 1.1 + 9.7, uvY * 8.2 + sp * 0.9 + 1.9)
  const noise = n1 * 0.68 + n2 * 0.32
  const organicDist = Math.hypot(dx, dy) + (noise - 0.5) * 0.24
  const radius = mix(0.06, 0.85, coverageFrac)
  return 1 - smoothstep(radius - 0.12, radius + 0.12, organicDist)
}

export function glyphMatrixImageData(
  image: ImageBuffer,
  cell: number,
  coverage: number,
  contrast: number,
  mode: number,
  seed = 42,
) {
  const coverageFrac = clamp01(coverage / 100)
  if (coverageFrac <= 0.001) return

  const { width, height } = image
  const source = { data: image.data.slice(), width, height }
  const size = Math.max(0.25, cell)
  const contrastFrac = clamp01(contrast / 100)
  const resolvedMode = glyphMatrixMode(mode)
  const sp = seedPhase(seed)
  const fade = patternFade(size, 1.5, 3.0)
  const px = 0.5 / Math.max(size, 1)
  const k = size * 0.25
  const invW = 1 / Math.max(width, 1)
  const invH = 1 / Math.max(height, 1)

  for (let y = 0; y < height; y += 1) {
    const cellY = Math.floor((y + 0.5) / size)
    const fy = fract((y + 0.5) / size)
    const cy = (cellY + 0.5) * size - 0.5
    const uvY = (cy + 0.5) * invH
    for (let x = 0; x < width; x += 1) {
      const cellX = Math.floor((x + 0.5) / size)
      const fx = fract((x + 0.5) / size)
      const cx = (cellX + 0.5) * size - 0.5
      const uvX = (cx + 0.5) * invW
      const index = (y * width + x) * 4
      const orig = texel(source, x, y)

      const cloud = cellCloudMask(uvX, uvY, coverageFrac, sp)
      if (cloud <= 0.001) {
        image.data[index] = orig[0] * 255
        image.data[index + 1] = orig[1] * 255
        image.data[index + 2] = orig[2] * 255
        image.data[index + 3] = orig[3] * 255
        continue
      }

      const s0 = texel(source, cx, cy)
      const s1 = texel(source, cx + k, cy)
      const s2 = texel(source, cx - k, cy)
      const s3 = texel(source, cx, cy + k)
      const s4 = texel(source, cx, cy - k)

      const avgR = (s0[0] + s1[0] + s2[0] + s3[0] + s4[0]) / 5
      const avgG = (s0[1] + s1[1] + s2[1] + s3[1] + s4[1]) / 5
      const avgB = (s0[2] + s1[2] + s2[2] + s3[2] + s4[2]) / 5
      const avgA = (s0[3] + s1[3] + s2[3] + s3[3] + s4[3]) / 5
      const avgDark = (darkness(s0) + darkness(s1) + darkness(s2) + darkness(s3) + darkness(s4)) / 5

      const d = Math.max(Math.abs(fx - 0.5), Math.abs(fy - 0.5))
      const edgeTaper = smoothstep(0, 0.85, cloud)
      const blend = smoothstep(0, 0.45, cloud)
      const paper = paperAlpha(orig[3])

      if (resolvedMode === 0) {
        const tone = toneContrast(avgDark, contrastFrac) * edgeTaper
        let mark = glyphMark(tone, d, px)
        mark += (toneContrast(darkness(orig), contrastFrac) * edgeTaper - mark) * fade
        const outA = paper + mark * (1 - paper)
        if (blend >= 0.999) {
          writeOverWhite(image.data, index, 1 - mark, 1 - mark, 1 - mark, outA)
        } else {
          const gA = outA
          const gr = gA > 0 ? clamp01((1 - mark - (1 - gA)) / gA) : 0
          const gg = gr
          const gb = gr
          image.data[index] = mix(orig[0], gr, blend) * 255
          image.data[index + 1] = mix(orig[1], gg, blend) * 255
          image.data[index + 2] = mix(orig[2], gb, blend) * 255
          image.data[index + 3] = mix(orig[3], gA, blend) * 255
        }
      } else if (resolvedMode === 1) {
        const tone = toneContrast(avgDark, contrastFrac) * edgeTaper
        let mark = glyphMark(tone, d, px)
        mark += (toneContrast(darkness(orig), contrastFrac) * edgeTaper - mark) * fade
        const boost = 1 + contrastFrac * 0.45
        const cellR = clamp01((avgR - 0.5) * boost + 0.5) * 0.92
        const cellG = clamp01((avgG - 0.5) * boost + 0.5) * 0.92
        const cellB = clamp01((avgB - 0.5) * boost + 0.5) * 0.92
        const bgMix = coverageFrac >= 0.999 ? 1 : 0.78
        const bgR = mix(orig[0], PAPER_RGB[0], bgMix)
        const bgG = mix(orig[1], PAPER_RGB[1], bgMix)
        const bgB = mix(orig[2], PAPER_RGB[2], bgMix)
        const outA = paper + mark * avgA * (1 - paper)
        const wR = mix(paper > 0 ? bgR : 1, cellR, mark)
        const wG = mix(paper > 0 ? bgG : 1, cellG, mark)
        const wB = mix(paper > 0 ? bgB : 1, cellB, mark)
        if (blend >= 0.999) {
          writeOverWhite(image.data, index, wR, wG, wB, outA)
        } else {
          const gr = outA > 0 ? clamp01((wR - (1 - outA)) / outA) : 0
          const gg = outA > 0 ? clamp01((wG - (1 - outA)) / outA) : 0
          const gb = outA > 0 ? clamp01((wB - (1 - outA)) / outA) : 0
          image.data[index] = mix(orig[0], gr, blend) * 255
          image.data[index + 1] = mix(orig[1], gg, blend) * 255
          image.data[index + 2] = mix(orig[2], gb, blend) * 255
          image.data[index + 3] = mix(orig[3], outA, blend) * 255
        }
      } else {
        // Inverted: bright tones punch pale architectural glyphs out of deep charcoal ink.
        const bright = (1 - avgDark) * avgA
        const tone = toneContrast(bright, contrastFrac) * edgeTaper
        let mark = glyphMark(tone, d, px)
        mark += (toneContrast((1 - darkness(orig)) * orig[3], contrastFrac) * edgeTaper - mark) * fade
        const inkLevel = 0.07
        const gr = mix(inkLevel, PAPER_RGB[0], mark)
        const gg = mix(inkLevel, PAPER_RGB[1], mark)
        const gb = mix(inkLevel, PAPER_RGB[2], mark)
        const outA = orig[3]
        image.data[index] = mix(orig[0], gr, blend) * 255
        image.data[index + 1] = mix(orig[1], gg, blend) * 255
        image.data[index + 2] = mix(orig[2], gb, blend) * 255
        image.data[index + 3] = outA * 255
      }
    }
  }
}

// --- Subdivision helpers ---

function pixelRichness(pixel: readonly number[]) {
  const maxC = Math.max(pixel[0]!, pixel[1]!, pixel[2]!)
  const minC = Math.min(pixel[0]!, pixel[1]!, pixel[2]!)
  return darkness(pixel) + (maxC - minC) * 0.65 * pixel[3]!
}

function digitPixel(digit: number, gx: number, gy: number) {
  if (gx < 0 || gx >= 3 || gy < 0 || gy >= 5) return 0
  const mask = DIGIT_MASKS[clampIndex(digit, 10)] ?? 0
  const bitIndex = 14 - (gy * 3 + gx)
  return (mask >> bitIndex) & 1
}

export function subdivisionImageData(
  image: ImageBuffer,
  columns: number,
  stretch: number,
  dropouts: number,
  guides: number,
  seed = 42,
) {
  const stretchFrac = clamp01(stretch / 100)
  const dropFrac = clamp01(dropouts / 100)
  const guideMode = subdivisionGuides(guides)
  if (stretchFrac <= 0.001 && dropFrac <= 0.001 && guideMode === 0) return

  const { width, height } = image
  const source = { data: image.data.slice(), width, height }
  const cols = Math.min(MAX_SUBDIVISION_COLS, Math.max(3, Math.round(columns)))
  const sp = seedPhase(seed)
  const longSide = Math.max(width, height, 1)
  const lw = Math.max(1, Math.floor(longSide / 960 + 0.5))
  const digitScale = Math.max(1, Math.floor(longSide / 560 + 0.5))

  // Use half-open pixel intervals for both cell lookup and guides. Accumulate
  // integer weights so rounding cannot drift between CPU and shader.
  function boundaries(count: number, extent: number, weight: (i: number) => number) {
    const edges = [0]
    let total = 0
    for (let i = 0; i < count; i++) {
      total += weight(i)
      edges.push(total)
    }
    return edges.map((edge) => Math.round((edge * extent) / total))
  }

  const xs = boundaries(cols, width, (i) => 42 + Math.floor(118 * hash12(i + 1, sp + 3.1)))
  for (let colIdx = 0; colIdx < cols; colIdx++) {
    const x0 = xs[colIdx]!
    const x1 = xs[colIdx + 1]!
    if (x1 === x0) continue
    const rows = Math.min(MAX_SUBDIVISION_ROWS, Math.floor(3 + hash12(colIdx + 1, sp + 7.3) * (cols * 0.5 + 3.5)))
    const ys = boundaries(rows, height, (j) => 38 + Math.floor(124 * hash12(colIdx * 19 + j + 1, sp + 13.7)))
    for (let rowIdx = 0; rowIdx < rows; rowIdx++) {
      const y0 = ys[rowIdx]!
      const y1 = ys[rowIdx + 1]!
      if (y1 === y0) continue
      const yMid = 0.5 * (y0 + y1 - 1)

      const xA = mix(x0, x1 - 1, 0.2)
      const xB = mix(x0, x1 - 1, 0.5)
      const xC = mix(x0, x1 - 1, 0.8)
      const sA = texel(source, xA, yMid)
      const sB = texel(source, xB, yMid)
      const sC = texel(source, xC, yMid)

      const richA = pixelRichness(sA)
      const richB = pixelRichness(sB)
      const richC = pixelRichness(sC)
      const anchorTie = hash12(colIdx * 11.3 + rowIdx * 43.1, sp + 53.9)

      let bestAnchorX = xB
      let maxRich = richB
      if (richA > maxRich + (anchorTie - 0.5) * 0.04) {
        maxRich = richA
        bestAnchorX = xA
      }
      if (richC > maxRich + (0.5 - anchorTie) * 0.04) {
        maxRich = richC
        bestAnchorX = xC
      }

      const diffAB = Math.hypot(sA[0] - sB[0], sA[1] - sB[1], sA[2] - sB[2])
      const diffBC = Math.hypot(sB[0] - sC[0], sB[1] - sC[1], sB[2] - sC[2])
      const cellActivity = clamp01(maxRich * 0.85 + (diffAB + diffBC) * 0.45)

      const dropRand = hash12(colIdx * 31.7 + rowIdx * 5.3, sp + 29.1)
      const dropProb = dropFrac * (0.35 + 1.05 * (1 - cellActivity))
      const isDropout = dropFrac > 0.001 && dropRand < dropProb

      const stretchRand = hash12(colIdx * 17.9 + rowIdx * 23.7, sp + 71.3)
      const isStretch = !isDropout && stretchFrac > 0.001 && stretchRand < stretchFrac

      for (let y = y0; y < y1; y++) {
        const sliced = isStretch ? texel(source, bestAnchorX, y) : null
        for (let x = x0; x < x1; x++) {
          // Stretch colour only, preserving cutouts and the original antialiasing.
          const orig = texel(source, x, y)
          if (orig[3] === 0) continue
          let r = orig[0]
          let g = orig[1]
          let b = orig[2]
          let a = orig[3]

          if (isDropout) {
            if (orig[3] > 0.75) {
              r = PAPER_RGB[0]
              g = PAPER_RGB[1]
              b = PAPER_RGB[2]
            } else {
              r = 0
              g = 0
              b = 0
              a = 0
            }
          } else if (sliced && sliced[3] > 0) {
            r = sliced[0]
            g = sliced[1]
            b = sliced[2]
          }

          if (guideMode >= 1 && a > 0.05) {
            const cellW = x1 - x0
            const cellH = y1 - y0
            const dx = x - x0
            const dy = y - y0
            const onHairline = dx < lw || dy < lw || x >= width - lw || y >= height - lw
            const onTick =
              (dx < lw * 3 && Math.abs(y - yMid) < lw * 0.75) ||
              (dy < lw * 3 && Math.abs(x - 0.5 * (x0 + x1)) < lw * 0.75)

            if (onHairline || onTick) {
              const darkCorner = luma(r, g, b) < 0.25
              const gr = darkCorner ? PAPER_RGB[0] : 0.11
              const gg = darkCorner ? PAPER_RGB[1] : 0.11
              const gb = darkCorner ? PAPER_RGB[2] : 0.12
              const lineAlpha = onTick ? 0.52 : 0.3
              r = mix(r, gr, lineAlpha)
              g = mix(g, gg, lineAlpha)
              b = mix(b, gb, lineAlpha)
            }

            if (guideMode === 2 && cellW >= 24 * digitScale && cellH >= 18 * digitScale) {
              const showIndex = hash12(colIdx * 7.1 + rowIdx * 13.9, sp + 91.7) < (isDropout ? 0.65 : 0.35)
              if (showIndex) {
                const pad = 4 * digitScale
                const lx = Math.floor((dx - pad) / digitScale)
                const ly = Math.floor((dy - pad) / digitScale)
                if (ly >= 0 && ly < 5 && lx >= 0 && lx < 7 && lx !== 3) {
                  const code = (Math.floor(colIdx * 7 + rowIdx * 11 + hash12(colIdx, rowIdx + sp) * 89) % 99) + 1
                  const digit = lx < 3 ? Math.floor(code / 10) : code % 10
                  const gx = lx < 3 ? lx : lx - 4
                  if (digitPixel(digit, gx, ly) > 0) {
                    const darkCorner = luma(r, g, b) < 0.32
                    const ir = darkCorner ? PAPER_RGB[0] : 0.08
                    const ig = darkCorner ? PAPER_RGB[1] : 0.08
                    const ib = darkCorner ? PAPER_RGB[2] : 0.09
                    r = mix(r, ir, 0.78)
                    g = mix(g, ig, 0.78)
                    b = mix(b, ib, 0.78)
                  }
                }
              }
            }
          }

          const index = (y * width + x) * 4
          image.data[index] = r * 255
          image.data[index + 1] = g * 255
          image.data[index + 2] = b * 255
          image.data[index + 3] = a * 255
        }
      }
    }
  }
}

// --- WebGL shaders (1:1 mirror of the CPU paths above) ---

const ALGO_PRELUDE = `
  precision highp float;
  uniform sampler2D uTexture;
  uniform float uStepW;
  uniform float uStepH;
  varying vec2 vTexCoord;

  const vec3 PAPER_RGB = vec3(0.949, 0.945, 0.929);

  vec2 texSize() {
    return floor(vec2(1.0 / uStepW, 1.0 / uStepH) + 0.5);
  }
  vec2 pixelCoord() {
    return floor(vTexCoord * texSize());
  }
  vec4 texel(vec2 p) {
    vec2 size = texSize();
    vec2 q = clamp(floor(p + 0.5), vec2(0.0), size - 1.0);
    return texture2D(uTexture, (q + 0.5) / size);
  }
  float luma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
  }
  float darkness(vec4 c) {
    return (1.0 - luma(c.rgb)) * c.a;
  }
  float hash12(vec2 p) {
    vec2 q = floor(p * 128.0 + 0.5);
    float key = dot(q, vec2(73.0, 151.0));
    float n = mod(floor(key / 16.0), 4096.0);
    float m = mod(floor(n * n / 32.0) + key, 4096.0);
    return mod(floor(m * m / 16.0) + n * 37.0, 4096.0) / 4096.0;
  }
  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return a + (b - a) * f.x + (c - a) * f.y + (a - b - c + d) * f.x * f.y;
  }
  float patternFade(float sizePx, float lo, float hi) {
    return clamp((hi - sizePx) / (hi - lo), 0.0, 1.0);
  }
  float paperAlpha(float a) {
    return smoothstep(0.75, 1.0, a);
  }
  vec4 overWhite(vec3 w, float a) {
    if (a <= 0.0) return vec4(0.0);
    return vec4(clamp((w - (1.0 - a)) / a, 0.0, 1.0), clamp(a, 0.0, 1.0));
  }
`

const GLYPH_MATRIX_SOURCE = `${ALGO_PRELUDE}
  uniform float uCell;
  uniform float uCoverage;
  uniform float uContrast;
  uniform float uMode;
  uniform float uSeed;

  float toneContrast(float v) {
    return clamp((v - 0.5) * (1.0 + uContrast * 3.0) + 0.5, 0.0, 1.0);
  }
  float glyphBox(float d, float r, float px) {
    return 1.0 - smoothstep(r - px, r + px, d);
  }
  float glyphRing(float d, float outerR, float innerR, float px) {
    return glyphBox(d, outerR, px) * (1.0 - glyphBox(d, innerR, px));
  }
  float glyphMark(float tone, float d, float px) {
    if (tone < 0.08) return 0.0;
    if (tone < 0.22) return glyphBox(d, 0.11, px);
    if (tone < 0.38) return glyphBox(d, 0.22, px);
    if (tone < 0.56) return glyphRing(d, 0.41, 0.23, px);
    if (tone < 0.76) return glyphRing(d, 0.44, 0.13, px);
    if (tone < 0.91) return glyphBox(d, 0.45, px);
    return 1.0;
  }
  float cellCloudMask(vec2 uv) {
    if (uCoverage >= 0.999) return 1.0;
    if (uCoverage <= 0.001) return 0.0;
    vec2 center = vec2(
      0.38 + 0.24 * hash12(vec2(uSeed + 1.3, 7.1)),
      0.42 + 0.20 * hash12(vec2(uSeed + 5.7, 19.3))
    );
    float n1 = valueNoise(uv * 3.8 + vec2(uSeed * 0.7 + 2.1, uSeed * 0.5 + 4.3));
    float n2 = valueNoise(uv * 8.2 + vec2(uSeed * 1.1 + 9.7, uSeed * 0.9 + 1.9));
    float noise = n1 * 0.68 + n2 * 0.32;
    float organicDist = length(uv - center) + (noise - 0.5) * 0.24;
    float radius = mix(0.06, 0.85, uCoverage);
    return 1.0 - smoothstep(radius - 0.12, radius + 0.12, organicDist);
  }

  void main() {
    vec2 p = pixelCoord();
    vec4 orig = texel(p);
    if (uCoverage <= 0.001) {
      gl_FragColor = orig;
      return;
    }
    vec2 size = texSize();
    vec2 cell = floor((p + 0.5) / uCell);
    vec2 f = fract((p + 0.5) / uCell);
    vec2 c = (cell + 0.5) * uCell - 0.5;
    vec2 uv = (c + 0.5) / max(size, vec2(1.0));
    float cloud = cellCloudMask(uv);
    if (cloud <= 0.001) {
      gl_FragColor = orig;
      return;
    }

    float k = uCell * 0.25;
    vec4 s0 = texel(c);
    vec4 s1 = texel(c + vec2(k, 0.0));
    vec4 s2 = texel(c - vec2(k, 0.0));
    vec4 s3 = texel(c + vec2(0.0, k));
    vec4 s4 = texel(c - vec2(0.0, k));
    vec4 avg = (s0 + s1 + s2 + s3 + s4) * 0.2;
    float avgDark = (darkness(s0) + darkness(s1) + darkness(s2) + darkness(s3) + darkness(s4)) * 0.2;

    float d = max(abs(f.x - 0.5), abs(f.y - 0.5));
    float px = 0.5 / max(uCell, 1.0);
    float fade = patternFade(uCell, 1.5, 3.0);
    float edgeTaper = smoothstep(0.0, 0.85, cloud);
    float blend = smoothstep(0.0, 0.45, cloud);
    float paper = paperAlpha(orig.a);

    if (uMode < 0.5) {
      float tone = toneContrast(avgDark) * edgeTaper;
      float mark = mix(glyphMark(tone, d, px), toneContrast(darkness(orig)) * edgeTaper, fade);
      vec4 glyph = overWhite(vec3(1.0 - mark), paper + mark * (1.0 - paper));
      gl_FragColor = mix(orig, glyph, blend);
    } else if (uMode < 1.5) {
      float tone = toneContrast(avgDark) * edgeTaper;
      float mark = mix(glyphMark(tone, d, px), toneContrast(darkness(orig)) * edgeTaper, fade);
      vec3 cellCol = clamp((avg.rgb - 0.5) * (1.0 + uContrast * 0.45) + 0.5, 0.0, 1.0) * 0.92;
      float bgMix = uCoverage >= 0.999 ? 1.0 : 0.78;
      vec3 bg = mix(orig.rgb, PAPER_RGB, bgMix);
      float outA = paper + mark * avg.a * (1.0 - paper);
      vec3 w = mix(paper > 0.0 ? bg : vec3(1.0), cellCol, mark);
      vec4 glyph = overWhite(w, outA);
      gl_FragColor = mix(orig, glyph, blend);
    } else {
      float tone = toneContrast((1.0 - avgDark) * avg.a) * edgeTaper;
      float mark = mix(glyphMark(tone, d, px), toneContrast((1.0 - darkness(orig)) * orig.a) * edgeTaper, fade);
      vec3 invRgb = mix(vec3(0.07), PAPER_RGB, mark);
      gl_FragColor = vec4(mix(orig.rgb, invRgb, blend), orig.a);
    }
  }
`

const SUBDIVISION_SOURCE = `${ALGO_PRELUDE}
  uniform float uColumns;
  uniform float uStretch;
  uniform float uDropouts;
  uniform float uGuides;
  uniform float uSeed;

  float pixelRichness(vec4 px) {
    float maxC = max(px.r, max(px.g, px.b));
    float minC = min(px.r, min(px.g, px.b));
    return darkness(px) + (maxC - minC) * 0.65 * px.a;
  }

  float digitMask(float d) {
    if (d < 0.5) return 31599.0;
    if (d < 1.5) return 11415.0;
    if (d < 2.5) return 29671.0;
    if (d < 3.5) return 29647.0;
    if (d < 4.5) return 23497.0;
    if (d < 5.5) return 31183.0;
    if (d < 6.5) return 31215.0;
    if (d < 7.5) return 29257.0;
    if (d < 8.5) return 31727.0;
    return 31695.0;
  }

  float digitBit(float d, float gx, float gy) {
    float mask = digitMask(d);
    float bitIndex = 14.0 - (gy * 3.0 + gx);
    return mod(floor(mask / exp2(bitIndex)), 2.0);
  }

  void main() {
    vec2 p = pixelCoord();
    vec4 orig = texel(p);
    if (uStretch <= 0.001 && uDropouts <= 0.001 && uGuides < 0.5) {
      gl_FragColor = orig;
      return;
    }

    vec2 size = texSize();
    float cols = clamp(floor(uColumns + 0.5), 3.0, ${MAX_SUBDIVISION_COLS.toFixed(1)});

    float totalW = 0.0;
    for (int i = 0; i < ${MAX_SUBDIVISION_COLS}; i++) {
      float fi = float(i);
      if (fi < cols) {
        totalW += 42.0 + floor(118.0 * hash12(vec2(fi + 1.0, uSeed + 3.1)));
      }
    }

    float colIdx = cols - 1.0;
    float x0 = 0.0;
    float x1 = size.x;
    float accX = 0.0;
    bool foundCol = false;
    for (int i = 0; i < ${MAX_SUBDIVISION_COLS}; i++) {
      float fi = float(i);
      if (fi < cols && !foundCol) {
        float w = 42.0 + floor(118.0 * hash12(vec2(fi + 1.0, uSeed + 3.1)));
        float nextAcc = accX + w;
        float edge = floor(nextAcc * size.x / totalW + 0.5);
        if (p.x < edge) {
          colIdx = fi;
          x0 = floor(accX * size.x / totalW + 0.5);
          x1 = edge;
          foundCol = true;
        }
        accX = nextAcc;
      }
    }

    float rows = clamp(floor(3.0 + hash12(vec2(colIdx + 1.0, uSeed + 7.3)) * (cols * 0.5 + 3.5)), 3.0, ${MAX_SUBDIVISION_ROWS.toFixed(1)});
    float totalH = 0.0;
    for (int j = 0; j < ${MAX_SUBDIVISION_ROWS}; j++) {
      float fj = float(j);
      if (fj < rows) {
        totalH += 38.0 + floor(124.0 * hash12(vec2(colIdx * 19.0 + fj + 1.0, uSeed + 13.7)));
      }
    }

    float rowIdx = rows - 1.0;
    float y0 = 0.0;
    float y1 = size.y;
    float accY = 0.0;
    bool foundRow = false;
    for (int j = 0; j < ${MAX_SUBDIVISION_ROWS}; j++) {
      float fj = float(j);
      if (fj < rows && !foundRow) {
        float h = 38.0 + floor(124.0 * hash12(vec2(colIdx * 19.0 + fj + 1.0, uSeed + 13.7)));
        float nextAcc = accY + h;
        float edge = floor(nextAcc * size.y / totalH + 0.5);
        if (p.y < edge) {
          rowIdx = fj;
          y0 = floor(accY * size.y / totalH + 0.5);
          y1 = edge;
          foundRow = true;
        }
        accY = nextAcc;
      }
    }

    float yMid = 0.5 * (y0 + y1 - 1.0);

    float xA = mix(x0, x1 - 1.0, 0.2);
    float xB = mix(x0, x1 - 1.0, 0.5);
    float xC = mix(x0, x1 - 1.0, 0.8);
    vec4 sA = texel(vec2(xA, yMid));
    vec4 sB = texel(vec2(xB, yMid));
    vec4 sC = texel(vec2(xC, yMid));

    float richA = pixelRichness(sA);
    float richB = pixelRichness(sB);
    float richC = pixelRichness(sC);
    float anchorTie = hash12(vec2(colIdx * 11.3 + rowIdx * 43.1, uSeed + 53.9));

    float bestAnchorX = xB;
    float maxRich = richB;
    if (richA > maxRich + (anchorTie - 0.5) * 0.04) {
      maxRich = richA;
      bestAnchorX = xA;
    }
    if (richC > maxRich + (0.5 - anchorTie) * 0.04) {
      maxRich = richC;
      bestAnchorX = xC;
    }

    float cellActivity = clamp(maxRich * 0.85 + (length(sA.rgb - sB.rgb) + length(sB.rgb - sC.rgb)) * 0.45, 0.0, 1.0);
    float dropRand = hash12(vec2(colIdx * 31.7 + rowIdx * 5.3, uSeed + 29.1));
    float dropProb = uDropouts * (0.35 + 1.05 * (1.0 - cellActivity));
    bool isDropout = uDropouts > 0.001 && dropRand < dropProb;
    float stretchRand = hash12(vec2(colIdx * 17.9 + rowIdx * 23.7, uSeed + 71.3));
    bool isStretch = !isDropout && uStretch > 0.001 && stretchRand < uStretch;

    vec4 outColor = orig;
    if (isDropout) {
      outColor = orig.a > 0.75 ? vec4(PAPER_RGB, orig.a) : vec4(0.0);
    } else if (isStretch) {
      vec4 sliced = texel(vec2(bestAnchorX, p.y));
      if (orig.a > 0.0 && sliced.a > 0.0) outColor.rgb = sliced.rgb;
    }

    if (uGuides >= 0.5 && outColor.a > 0.05) {
      float longSide = max(size.x, max(size.y, 1.0));
      float lw = max(1.0, floor(longSide / 960.0 + 0.5));
      float dx = p.x - x0;
      float dy = p.y - y0;
      bool onHairline = (dx < lw) || (dy < lw) || p.x >= size.x - lw || p.y >= size.y - lw;
      bool onTick = (dx < lw * 3.0 && abs(p.y - yMid) < lw * 0.75) ||
                    (dy < lw * 3.0 && abs(p.x - 0.5 * (x0 + x1)) < lw * 0.75);
      if (onHairline || onTick) {
        vec3 lineCol = luma(outColor.rgb) < 0.25 ? PAPER_RGB : vec3(0.11, 0.11, 0.12);
        outColor.rgb = mix(outColor.rgb, lineCol, onTick ? 0.52 : 0.30);
      }

      if (uGuides >= 1.5) {
        float ds = max(1.0, floor(longSide / 560.0 + 0.5));
        float cellW = x1 - x0;
        float cellH = y1 - y0;
        if (cellW >= 24.0 * ds && cellH >= 18.0 * ds) {
          float idxRand = hash12(vec2(colIdx * 7.1 + rowIdx * 13.9, uSeed + 91.7));
          if (idxRand < (isDropout ? 0.65 : 0.35)) {
            float pad = 4.0 * ds;
            float lx = floor((dx - pad) / ds);
            float ly = floor((dy - pad) / ds);
            if (ly >= 0.0 && ly < 5.0 && lx >= 0.0 && lx < 7.0 && abs(lx - 3.0) > 0.5) {
              float code = mod(floor(colIdx * 7.0 + rowIdx * 11.0 + hash12(vec2(colIdx, rowIdx + uSeed)) * 89.0), 99.0) + 1.0;
              float digit = lx < 3.0 ? floor(code / 10.0) : mod(code, 10.0);
              float gx = lx < 3.0 ? lx : lx - 4.0;
              if (digitBit(digit, gx, ly) > 0.5) {
                vec3 inkCol = luma(outColor.rgb) < 0.32 ? PAPER_RGB : vec3(0.08, 0.08, 0.09);
                outColor.rgb = mix(outColor.rgb, inkCol, 0.78);
              }
            }
          }
        }
      }
    }

    gl_FragColor = outColor;
  }
`

// --- Fabric filter classes ---

type GlyphMatrixProps = {
  cell: number
  coverage: number
  contrast: number
  mode: number
  seed: number
}

export class GlyphMatrix extends filters.BaseFilter<'GlyphMatrix', GlyphMatrixProps> {
  declare cell: number
  declare coverage: number
  declare contrast: number
  declare mode: number
  declare seed: number

  static type = 'GlyphMatrix'
  static defaults: GlyphMatrixProps = { cell: 18, coverage: 100, contrast: 35, mode: 0, seed: 42 }
  static uniformLocations = ['uCell', 'uCoverage', 'uContrast', 'uMode', 'uSeed']

  getFragmentSource() {
    return GLYPH_MATRIX_SOURCE
  }

  applyTo2d({ imageData }: { imageData: ImageData }) {
    glyphMatrixImageData(imageData, this.cell, this.coverage, this.contrast, this.mode, this.seed)
  }

  sendUniformData(gl: WebGLRenderingContext, uniformLocations: WebGLUniformMap) {
    gl.uniform1f(uniformLocations.uCell, Math.max(0.25, this.cell))
    gl.uniform1f(uniformLocations.uCoverage, clamp01(this.coverage / 100))
    gl.uniform1f(uniformLocations.uContrast, clamp01(this.contrast / 100))
    gl.uniform1f(uniformLocations.uMode, glyphMatrixMode(this.mode))
    gl.uniform1f(uniformLocations.uSeed, seedPhase(this.seed))
  }

  isNeutralState() {
    return this.coverage <= 0
  }
}

type SubdivisionProps = {
  columns: number
  stretch: number
  dropouts: number
  guides: number
  seed: number
}

export class Subdivision extends filters.BaseFilter<'Subdivision', SubdivisionProps> {
  declare columns: number
  declare stretch: number
  declare dropouts: number
  declare guides: number
  declare seed: number

  static type = 'Subdivision'
  static defaults: SubdivisionProps = { columns: 7, stretch: 55, dropouts: 20, guides: 0, seed: 42 }
  static uniformLocations = ['uColumns', 'uStretch', 'uDropouts', 'uGuides', 'uSeed']

  getFragmentSource() {
    return SUBDIVISION_SOURCE
  }

  applyTo2d({ imageData }: { imageData: ImageData }) {
    subdivisionImageData(imageData, this.columns, this.stretch, this.dropouts, this.guides, this.seed)
  }

  sendUniformData(gl: WebGLRenderingContext, uniformLocations: WebGLUniformMap) {
    gl.uniform1f(uniformLocations.uColumns, Math.min(MAX_SUBDIVISION_COLS, Math.max(3, Math.round(this.columns))))
    gl.uniform1f(uniformLocations.uStretch, clamp01(this.stretch / 100))
    gl.uniform1f(uniformLocations.uDropouts, clamp01(this.dropouts / 100))
    gl.uniform1f(uniformLocations.uGuides, subdivisionGuides(this.guides))
    gl.uniform1f(uniformLocations.uSeed, seedPhase(this.seed))
  }

  isNeutralState() {
    return this.stretch <= 0 && this.dropouts <= 0 && subdivisionGuides(this.guides) === 0
  }
}

classRegistry.setClass(GlyphMatrix)
classRegistry.setClass(Subdivision)
