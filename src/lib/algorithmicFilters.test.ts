import { describe, expect, it } from 'vitest'
import {
  GLYPH_MATRIX_MODES,
  GlyphMatrix,
  SUBDIVISION_GUIDES,
  Subdivision,
  glyphMatrixImageData,
  glyphMatrixMode,
  seedPhase,
  subdivisionGuides,
  subdivisionImageData,
} from './algorithmicFilters'

type Buffer = { data: Uint8ClampedArray; width: number; height: number }

function fill(width: number, height: number, rgba: [number, number, number, number]): Buffer {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let index = 0; index < data.length; index += 4) data.set(rgba, index)
  return { data, width, height }
}

function paint(width: number, height: number, at: (x: number, y: number) => [number, number, number, number]): Buffer {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) data.set(at(x, y), (y * width + x) * 4)
  }
  return { data, width, height }
}

function copy(image: Buffer): Buffer {
  return { data: image.data.slice(), width: image.width, height: image.height }
}

function pixel(image: Buffer, x: number, y: number) {
  return Array.from(image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4))
}

function mean(image: Buffer, channel: number) {
  let sum = 0
  for (let index = channel; index < image.data.length; index += 4) sum += image.data[index] ?? 0
  return sum / (image.data.length / 4)
}

function allTransparent(image: Buffer) {
  for (let index = 3; index < image.data.length; index += 4) if (image.data[index] !== 0) return false
  return true
}

describe('algorithmic filter helpers', () => {
  it('clamps discrete mode and guide indices', () => {
    expect(GLYPH_MATRIX_MODES).toEqual(['Ink', 'Color', 'Inverted'])
    expect(SUBDIVISION_GUIDES).toEqual(['Off', 'Hairlines', 'Indexed'])
    expect(glyphMatrixMode(-5)).toBe(0)
    expect(glyphMatrixMode(9)).toBe(2)
    expect(subdivisionGuides(-1)).toBe(0)
    expect(subdivisionGuides(99)).toBe(2)
  })

  it('maps arbitrary seeds into a bounded deterministic phase', () => {
    expect(seedPhase(42)).toBe(seedPhase(42))
    expect(seedPhase(42)).not.toBe(seedPhase(43))
    expect(seedPhase(999_999_123)).toBeGreaterThanOrEqual(0)
    expect(seedPhase(999_999_123)).toBeLessThan(140)
    expect(seedPhase(-77)).toBeGreaterThanOrEqual(0)
  })
})

describe('glyph matrix', () => {
  it('prints solid black as ink and pure white as bare paper in Ink mode', () => {
    const black = fill(32, 32, [0, 0, 0, 255])
    glyphMatrixImageData(black, 16, 100, 25, 0, 42)
    expect(mean(black, 0)).toBeLessThan(2)
    expect(mean(black, 3)).toBe(255)

    const white = fill(32, 32, [255, 255, 255, 255])
    glyphMatrixImageData(white, 16, 100, 25, 0, 42)
    expect(mean(white, 0)).toBe(255)
    expect(mean(white, 3)).toBe(255)
  })

  it('renders hollow frames in mid-gray cells (paper center surrounded by ink ring)', () => {
    // 135/255 luma -> ~0.47 darkness -> hollow square frame (0.38 <= tone < 0.56)
    const gray = fill(20, 20, [135, 135, 135, 255])
    glyphMatrixImageData(gray, 20, 100, 0, 0, 42)
    // Center of cell is open paper (bright)
    expect(pixel(gray, 10, 10)[0]).toBeGreaterThan(240)
    // Ring wall at ~0.32 offset from center (x = 16, y = 10) is ink (dark)
    expect(pixel(gray, 16, 10)[0]).toBeLessThan(15)
    // Outer gutter corner is open paper (bright)
    expect(pixel(gray, 0, 0)[0]).toBeGreaterThan(240)
  })

  it('preserves chromatic color in Color mode and keeps transparent layers clear', () => {
    const teal = fill(20, 20, [30, 120, 165, 255])
    glyphMatrixImageData(teal, 20, 100, 10, 1, 42)
    // On the glyph ring wall, blue stays clearly higher than red (chromatic, not monochrome).
    const ringPx = pixel(teal, 16, 10)
    expect(ringPx[2]).toBeGreaterThan(ringPx[0] + 60)

    const clear = fill(24, 24, [0, 0, 0, 0])
    glyphMatrixImageData(clear, 12, 100, 40, 0, 42)
    expect(allTransparent(clear)).toBe(true)

    const clearColor = fill(24, 24, [0, 0, 0, 0])
    glyphMatrixImageData(clearColor, 12, 100, 40, 1, 42)
    expect(allTransparent(clearColor)).toBe(true)
  })

  it('is a no-op at 0% coverage and responds deterministically to partial coverage + seed', () => {
    const source = paint(64, 64, (x, y) => [40 + x * 2, 70 + y * 2, 140, 255])
    const zero = copy(source)
    glyphMatrixImageData(zero, 12, 0, 30, 1, 42)
    expect(zero.data).toEqual(source.data)

    const a = copy(source)
    const b = copy(source)
    const c = copy(source)
    glyphMatrixImageData(a, 12, 50, 25, 1, 42)
    glyphMatrixImageData(b, 12, 50, 25, 1, 42)
    glyphMatrixImageData(c, 12, 50, 25, 1, 99)
    expect(a.data).toEqual(b.data)
    expect(a.data).not.toEqual(source.data)
    expect(a.data).not.toEqual(c.data)
  })

  it('fades cleanly at sub-pixel cell sizes instead of aliasing', () => {
    const gray = fill(16, 16, [120, 120, 120, 255])
    glyphMatrixImageData(gray, 0.5, 100, 0, 0, 42)
    const values = new Set(Array.from({ length: 256 }, (_, index) => gray.data[index * 4]))
    expect(values.size).toBe(1)
  })
})

describe('subdivision', () => {
  it('is a no-op when stretch, dropouts, and guides are all off', () => {
    const source = paint(32, 32, (x, y) => [x * 7, y * 7, 120, 255])
    const copyImg = copy(source)
    subdivisionImageData(copyImg, 7, 0, 0, 0, 42)
    expect(copyImg.data).toEqual(source.data)
  })

  it('horizontally extrudes pixels inside stretched cells', () => {
    // Horizontal rainbow gradient: a stretched row becomes constant horizontally within its cell.
    const gradient = paint(120, 60, (x, y) => [Math.round((x / 119) * 255), y * 4, 80, 255])
    const stretched = copy(gradient)
    subdivisionImageData(stretched, 6, 100, 0, 0, 42)
    expect(stretched.data).not.toEqual(gradient.data)
    // Count horizontally flat runs (adjacent pixels with identical red value); gradient has 0 flat pairs on same row
    // if spaced cleanly, while 100% horizontal extrusion makes almost every interior pixel equal to its neighbor.
    let flatPairs = 0
    for (let y = 0; y < 60; y += 1) {
      for (let x = 1; x < 120; x += 1) {
        if (pixel(stretched, x, y)[0] === pixel(stretched, x - 1, y)[0]) flatPairs += 1
      }
    }
    expect(flatPairs).toBeGreaterThan(60 * 90)
  })

  it('keeps transparent areas transparent even with dropouts and guides enabled', () => {
    const clear = fill(48, 48, [0, 0, 0, 0])
    subdivisionImageData(clear, 6, 80, 60, 2, 42)
    expect(allTransparent(clear)).toBe(true)
  })

  it('preserves the alpha mask when stretching across a cutout and antialiased edges', () => {
    const stripe = paint(320, 240, (x) => [95, 95, 95, x === 139 ? 128 : x >= 140 && x < 160 ? 255 : 0])
    const alpha = (image: Buffer) => image.data.filter((_, i) => i % 4 === 3)
    const before = alpha(stripe)
    subdivisionImageData(stripe, 7, 100, 0, 2, 42)
    expect(alpha(stripe)).toEqual(before)
  })

  it('draws every column boundary continuously, including after re-roll', () => {
    for (const seed of [42, 1234, 98765]) {
      const paper = fill(320, 240, [255, 255, 255, 255])
      subdivisionImageData(paper, 7, 0, 0, 1, seed)
      const rules = Array.from({ length: paper.width }, (_, x) => x).filter((x) => {
        for (let y = 0; y < paper.height; y++) {
          if (paper.data[(y * paper.width + x) * 4] === 255) return false
        }
        return true
      })
      expect(rules).toHaveLength(8) // six interior boundaries and two outer edges
    }
  })

  it('changes layout deterministically when seed is re-rolled', () => {
    const source = paint(80, 64, (x, y) => [x * 3, y * 3, 128, 255])
    const a = copy(source)
    const b = copy(source)
    const c = copy(source)
    subdivisionImageData(a, 7, 55, 25, 2, 42)
    subdivisionImageData(b, 7, 55, 25, 2, 42)
    subdivisionImageData(c, 7, 55, 25, 2, 137)
    expect(a.data).toEqual(b.data)
    expect(a.data).not.toEqual(source.data)
    expect(a.data).not.toEqual(c.data)
  })

  it('stamps hairlines and corner indices progressively across Guides modes', () => {
    const paper = fill(180, 140, [242, 241, 237, 255])
    const hairlines = copy(paper)
    const indexed = copy(paper)
    subdivisionImageData(hairlines, 5, 0, 0, 1, 42)
    subdivisionImageData(indexed, 5, 0, 0, 2, 42)
    // Hairlines darken cell edges compared to bare paper; Indexed darkens additional digit pixels.
    expect(mean(hairlines, 0)).toBeLessThan(mean(paper, 0))
    expect(mean(indexed, 0)).toBeLessThan(mean(hairlines, 0))
  })
})

describe('algorithmic filter classes', () => {
  it('serialize every param and round-trip through the Fabric class registry', async () => {
    const { classRegistry } = await import('fabric')
    const cases = [
      [
        new GlyphMatrix({ cell: 16, coverage: 60, contrast: 25, mode: 1, seed: 77 }),
        { cell: 16, coverage: 60, contrast: 25, mode: 1, seed: 77 },
      ],
      [
        new Subdivision({ columns: 8, stretch: 50, dropouts: 35, guides: 2, seed: 91 }),
        { columns: 8, stretch: 50, dropouts: 35, guides: 2, seed: 91 },
      ],
    ] as const
    for (const [filter, params] of cases) {
      expect(filter.toObject()).toEqual({ type: filter.type, ...params })
      const Revived = classRegistry.getClass(filter.type) as typeof GlyphMatrix
      const revived = await Revived.fromObject(filter.toObject())
      expect(revived.toObject()).toEqual(filter.toObject())
    }
  })

  it('detects neutral states accurately', () => {
    expect(new GlyphMatrix({ coverage: 0 }).isNeutralState()).toBe(true)
    expect(new GlyphMatrix({ coverage: 50 }).isNeutralState()).toBe(false)
    expect(new Subdivision({ stretch: 0, dropouts: 0, guides: 0 }).isNeutralState()).toBe(true)
    expect(new Subdivision({ stretch: 0, dropouts: 0, guides: 1 }).isNeutralState()).toBe(false)
  })
})
