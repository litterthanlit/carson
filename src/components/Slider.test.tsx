/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Slider } from './Slider'

const SWATCHES = [
  ['#111111', '#ff3b30'],
  ['#1d3557', '#e63946', '#f1faee'],
  ['#000000', '#00a8e8', '#ffd166', '#f4f1ea'],
] as const

const NAMES = ['Red / Black', 'Indigo / Terracotta', 'CMYK Pop'] as const

afterEach(() => {
  cleanup()
})

describe('Slider swatches', () => {
  it('renders a swatch group with exact buttons and color stops for each palette', () => {
    const { container } = render(
      <Slider
        label="Palette"
        value={1}
        min={0}
        max={2}
        format={(v) => NAMES[v] ?? String(v)}
        swatches={SWATCHES}
        onChange={vi.fn()}
        onCommit={vi.fn()}
      />,
    )

    const group = screen.getByRole('group', { name: 'Palette swatches' })
    expect(group.classList.contains('dial-swatches')).toBe(true)
    expect(container.querySelector('.dial')?.lastElementChild).toBe(group)

    const buttons = within(group).getAllByRole('button')
    expect(buttons).toHaveLength(SWATCHES.length)

    buttons.forEach((button, index) => {
      expect(button.getAttribute('aria-label')).toBe(NAMES[index])
      expect(button.getAttribute('title')).toBe(NAMES[index])
      const stops = button.querySelectorAll<HTMLElement>('.dial-swatch-stop')
      expect(stops).toHaveLength(SWATCHES[index]!.length)
      stops.forEach((stop, stopIndex) => {
        expect(stop.style.backgroundColor).not.toBe('')
        // Normalize hex via a scratch element's computed/inline rgb representation.
        const probe = document.createElement('span')
        probe.style.backgroundColor = SWATCHES[index]![stopIndex]!
        expect(stop.style.backgroundColor).toBe(probe.style.backgroundColor)
      })
    })
  })

  it('marks the active swatch with aria-pressed="true" and clamps out-of-range values', () => {
    const { rerender } = render(
      <Slider
        label="Palette"
        value={1}
        min={0}
        max={2}
        swatches={SWATCHES}
        onChange={vi.fn()}
        onCommit={vi.fn()}
      />,
    )

    const group = screen.getByRole('group', { name: 'Palette swatches' })
    const buttons = within(group).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])
    expect(buttons[1]!.classList.contains('active')).toBe(true)

    rerender(
      <Slider
        label="Palette"
        value={-5}
        min={0}
        max={2}
        swatches={SWATCHES}
        onChange={vi.fn()}
        onCommit={vi.fn()}
      />,
    )
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])

    rerender(
      <Slider
        label="Palette"
        value={99}
        min={0}
        max={2}
        swatches={SWATCHES}
        onChange={vi.fn()}
        onCommit={vi.fn()}
      />,
    )
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true'])
  })

  it('calls onChange and onCommit once on inactive swatch click and neither on active swatch click', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onCommit = vi.fn()
    render(
      <Slider
        label="Palette"
        value={1}
        min={0}
        max={2}
        format={(v) => NAMES[v] ?? String(v)}
        swatches={SWATCHES}
        onChange={onChange}
        onCommit={onCommit}
      />,
    )

    const group = screen.getByRole('group', { name: 'Palette swatches' })
    const buttons = within(group).getAllByRole('button')

    await user.click(buttons[1]!)
    expect(onChange).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()

    await user.click(buttons[2]!)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(2)
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(document.activeElement).not.toBe(buttons[2])
  })

  it('respects non-zero min when mapping swatches to values', () => {
    const onChange = vi.fn()
    const onCommit = vi.fn()
    render(
      <Slider
        label="Palette"
        value={11}
        min={10}
        max={12}
        swatches={SWATCHES}
        onChange={onChange}
        onCommit={onCommit}
      />,
    )

    const buttons = within(screen.getByRole('group', { name: 'Palette swatches' })).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])

    fireEvent.click(buttons[0]!)
    expect(onChange).toHaveBeenCalledWith(10)
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it('disables swatch buttons and blocks clicks when disabled', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onCommit = vi.fn()
    render(
      <Slider
        label="Palette"
        value={0}
        min={0}
        max={2}
        disabled
        swatches={SWATCHES}
        onChange={onChange}
        onCommit={onCommit}
      />,
    )

    const buttons = within(screen.getByRole('group', { name: 'Palette swatches' })).getAllByRole('button')
    for (const button of buttons) {
      expect(button).toHaveProperty('disabled', true)
    }

    await user.click(buttons[1]!)
    fireEvent.click(buttons[2]!)
    expect(onChange).not.toHaveBeenCalled()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('keeps swatch buttons out of Tab order so Tab keeps a single stop on the range input', async () => {
    const user = userEvent.setup()
    render(
      <>
        <button type="button">Before</button>
        <Slider
          label="Palette"
          value={0}
          min={0}
          max={2}
          swatches={SWATCHES}
          onChange={vi.fn()}
          onCommit={vi.fn()}
        />
        <button type="button">After</button>
      </>,
    )

    const buttons = within(screen.getByRole('group', { name: 'Palette swatches' })).getAllByRole('button')
    for (const button of buttons) {
      expect(button.tabIndex).toBe(-1)
    }

    const before = screen.getByRole('button', { name: 'Before' })
    const range = screen.getByRole('slider', { name: 'Palette' })
    const after = screen.getByRole('button', { name: 'After' })

    before.focus()
    await user.tab()
    expect(document.activeElement).toBe(range)
    await user.tab()
    expect(document.activeElement).toBe(after)
  })

  it('does not render swatches for variant="field" or empty swatches', () => {
    const { container, rerender } = render(
      <Slider
        label="Palette"
        variant="field"
        value={0}
        min={0}
        max={2}
        swatches={SWATCHES}
        onChange={vi.fn()}
        onCommit={vi.fn()}
      />,
    )

    expect(container.querySelector('.dial-swatches')).toBeNull()
    expect(screen.queryByRole('group')).toBeNull()

    rerender(
      <Slider
        label="Palette"
        variant="track"
        value={0}
        min={0}
        max={2}
        swatches={[]}
        onChange={vi.fn()}
        onCommit={vi.fn()}
      />,
    )

    expect(container.querySelector('.dial-swatches')).toBeNull()
  })
})
