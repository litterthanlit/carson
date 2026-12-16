/** @vitest-environment jsdom */
import type { ComponentProps } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FabricObject } from 'fabric'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Treatment } from '../../lib/treatments'
import type { SelectedState } from '../../types/editor'
import { AppliedTab } from './AppliedTab'

type AppliedTabProps = ComponentProps<typeof AppliedTab>

const SELECTED_LAYER: SelectedState = {
  id: 'layer-1',
  kind: 'image',
  name: 'Poster photo',
  left: 0,
  top: 0,
  angle: 0,
  opacity: 1,
  scaleX: 1,
  scaleY: 1,
  visible: true,
  locked: false,
}

function makeProps(overrides: Partial<AppliedTabProps> = {}): AppliedTabProps {
  return {
    posterTreatments: [],
    selected: SELECTED_LAYER,
    selectedObject: { id: 'layer-1' } as unknown as FabricObject,
    selectedTreatments: [],
    layerMask: null,
    onReorderPosterTreatment: vi.fn(),
    onRerollPosterTreatment: vi.fn(),
    onTogglePosterTreatment: vi.fn(),
    onRemovePosterTreatment: vi.fn(),
    onPreviewPosterTreatmentParams: vi.fn(),
    onUpdatePosterTreatmentParams: vi.fn(),
    onInvertLayerMask: vi.fn(),
    onToggleLayerMask: vi.fn(),
    onClearLayerMask: vi.fn(),
    onReorderLayerTreatment: vi.fn(),
    onRerollLayerTreatment: vi.fn(),
    onToggleLayerTreatment: vi.fn(),
    onRemoveLayerTreatment: vi.fn(),
    onPreviewLayerTreatmentParams: vi.fn(),
    onUpdateLayerTreatmentParams: vi.fn(),
    onSaveTreatmentStackAsComponent: vi.fn(),
    onSaveTreatmentStackAsGesture: vi.fn(),
    onSaveTreatmentAsInstrument: vi.fn(),
    savedInstruments: [],
    savedGestures: [],
    onApplySavedInstrument: vi.fn(),
    onApplyGesture: vi.fn(),
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
})

describe('AppliedTab fx swatches', () => {
  it('renders screenprint palette swatches with current palette active and updates on click', async () => {
    const user = userEvent.setup()
    const treatment: Treatment = {
      id: 'tx-screenprint',
      type: 'fx',
      fxKind: 'screenprint',
      seed: 42,
      enabled: true,
      params: { palette: 2, contrast: 40, balance: 10, offset: 0, grain: 25 },
    }
    const onPreviewLayerTreatmentParams = vi.fn()
    const onUpdateLayerTreatmentParams = vi.fn()

    render(
      <AppliedTab
        {...makeProps({
          selectedTreatments: [treatment],
          onPreviewLayerTreatmentParams,
          onUpdateLayerTreatmentParams,
        })}
      />,
    )

    const swatches = screen.getByRole('group', { name: 'Palette swatches' })
    const buttons = within(swatches).getAllByRole('button')
    expect(buttons).toHaveLength(6)
    expect(within(swatches).getByRole('button', { name: 'Indigo / Terracotta' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(
      within(swatches).getByRole('button', { name: 'Indigo / Terracotta' }).querySelectorAll('.dial-swatch-stop'),
    ).toHaveLength(3)
    expect(
      within(swatches).getByRole('button', { name: 'Ink / Vermilion' }).querySelectorAll('.dial-swatch-stop'),
    ).toHaveLength(4)
    expect(screen.queryByRole('group', { name: 'Misregister swatches' })).toBeNull()

    await user.click(within(swatches).getByRole('button', { name: 'Pine / Chartreuse' }))
    expect(onPreviewLayerTreatmentParams).toHaveBeenCalledTimes(1)
    expect(onPreviewLayerTreatmentParams).toHaveBeenCalledWith('tx-screenprint', { palette: 1 })
    expect(onUpdateLayerTreatmentParams).toHaveBeenCalledTimes(1)
    expect(onUpdateLayerTreatmentParams).toHaveBeenCalledWith('tx-screenprint', {})
  })

  it('renders inline two-ink swatches for risograph', () => {
    const treatment: Treatment = {
      id: 'tx-riso',
      type: 'fx',
      fxKind: 'risograph',
      seed: 7,
      enabled: true,
      params: { inks: 1, offset: 20, grain: 35 },
    }

    render(<AppliedTab {...makeProps({ selectedTreatments: [treatment] })} />)

    const swatches = screen.getByRole('group', { name: 'Inks swatches' })
    const buttons = within(swatches).getAllByRole('button')
    expect(buttons).toHaveLength(5)
    for (const button of buttons) {
      expect(button.querySelectorAll('.dial-swatch-stop')).toHaveLength(2)
    }
    expect(within(swatches).getByRole('button', { name: 'Black + Red' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('renders inline two-ink swatches for duotone', () => {
    const treatment: Treatment = {
      id: 'tx-duotone',
      type: 'fx',
      fxKind: 'duotone',
      seed: 9,
      enabled: true,
      params: { palette: 1, contrast: 30 },
    }

    render(<AppliedTab {...makeProps({ selectedTreatments: [treatment] })} />)

    const swatches = screen.getByRole('group', { name: 'Palette swatches' })
    const buttons = within(swatches).getAllByRole('button')
    expect(buttons).toHaveLength(5)
    for (const button of buttons) {
      expect(button.querySelectorAll('.dial-swatch-stop')).toHaveLength(2)
    }
    expect(within(swatches).getByRole('button', { name: 'Navy / Cream' }).getAttribute('aria-pressed')).toBe('true')
  })
})
