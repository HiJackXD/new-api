/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, within } from '@testing-library/react'
import i18next from 'i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createJSONStorage } from 'zustand/middleware'

import zhLocale from '@/i18n/locales/zh.json'
import { api } from '@/lib/api'
import {
  DEFAULT_CURRENCY_CONFIG,
  useSystemConfigStore,
} from '@/stores/system-config-store'

import { ModelCard } from '../components/model-card'
import { ModelDetailsContent } from '../components/model-details'
import { PricingTable } from '../components/pricing-table'
import {
  formatDiscountMultiplier,
  formatDiscountPercent,
  getPriceDiscountInfo,
} from '../lib/discount'
import type { PricingModel } from '../types'

vi.mock('@visactor/react-vchart', () => ({ VChart: () => null }))

function pricingModel(overrides: Partial<PricingModel> = {}): PricingModel {
  return {
    id: 1,
    model_name: 'discount-model',
    quota_type: 0,
    model_ratio: 1,
    completion_ratio: 3,
    enable_groups: ['default', 'discount'],
    group_ratio: { default: 1, discount: 0.5 },
    ...overrides,
  }
}

let queryClient: QueryClient
const originalStorage = useSystemConfigStore.persist.getOptions().storage

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    clear: () => storage.clear(),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() {
      return storage.size
    },
  })
  useSystemConfigStore.persist.setOptions({
    storage: createJSONStorage(() => localStorage),
  })
  useSystemConfigStore.getState().setConfig({
    currency: { ...DEFAULT_CURRENCY_CONFIG, quotaDisplayType: 'USD' },
  })
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { summary: {} } },
  })
})

afterEach(async () => {
  queryClient.clear()
  useSystemConfigStore
    .getState()
    .setConfig({ currency: { ...DEFAULT_CURRENCY_CONFIG } })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useSystemConfigStore.persist.setOptions({ storage: originalStorage })
  if (i18next.language !== 'en') {
    await act(() => i18next.changeLanguage('en'))
  }
})

describe('discount utilities', () => {
  it('returns null for standard and surcharge multipliers', () => {
    expect(getPriceDiscountInfo({ groupRatio: 1 })).toBeNull()
    expect(getPriceDiscountInfo({ groupRatio: 3 })).toBeNull()
    expect(
      getPriceDiscountInfo({
        groupRatio: 2,
        showRechargePrice: true,
        priceRate: 3,
        usdExchangeRate: 6,
      })
    ).toBeNull()
  })

  it('computes group, recharge, and combined discount info accurately', () => {
    expect(getPriceDiscountInfo({ groupRatio: 0.5 })).toMatchObject({
      effectiveMultiplier: 0.5,
      groupRatio: 0.5,
      rechargeMultiplier: 1,
      savingsPercent: 50,
    })
    expect(getPriceDiscountInfo({ groupRatio: 0.8 })).toMatchObject({
      effectiveMultiplier: 0.8,
    })
    expect(
      getPriceDiscountInfo({ groupRatio: 0.8 })?.savingsPercent
    ).toBeCloseTo(20)
    expect(getPriceDiscountInfo({ groupRatio: 0.125 })).toMatchObject({
      effectiveMultiplier: 0.125,
      savingsPercent: 87.5,
    })
    expect(getPriceDiscountInfo({ groupRatio: 0 })).toMatchObject({
      effectiveMultiplier: 0,
      savingsPercent: 100,
    })

    const rechargeOnly = getPriceDiscountInfo({
      groupRatio: 1,
      showRechargePrice: true,
      priceRate: 4,
      usdExchangeRate: 7,
    })
    if (!rechargeOnly) {
      throw new Error('Expected recharge discount info')
    }
    expect(formatDiscountMultiplier(rechargeOnly.effectiveMultiplier)).toBe(
      '0.571x'
    )
    expect(formatDiscountPercent(rechargeOnly.effectiveMultiplier)).toBe('42.9')

    const combined = getPriceDiscountInfo({
      groupRatio: 0.5,
      showRechargePrice: true,
      priceRate: 3,
      usdExchangeRate: 6,
    })
    expect(combined).toMatchObject({
      effectiveMultiplier: 0.25,
      groupRatio: 0.5,
      rechargeMultiplier: 0.5,
      savingsPercent: 75,
    })

    const surchargeWithRecharge = getPriceDiscountInfo({
      groupRatio: 1.5,
      showRechargePrice: true,
      priceRate: 3,
      usdExchangeRate: 6,
    })
    expect(surchargeWithRecharge).toMatchObject({
      effectiveMultiplier: 0.75,
      groupRatio: 1.5,
      rechargeMultiplier: 0.5,
      savingsPercent: 25,
    })
  })

  it('clamps extreme multiplier and percentage formatting edges', () => {
    expect(formatDiscountMultiplier(0.9999)).toBe('0.999x')
    expect(formatDiscountMultiplier(0.0001)).toBe('<0.001x')
    expect(formatDiscountPercent(0.0001)).toBe('99.9')
    expect(formatDiscountPercent(0.9999)).toBe('0.1')
    expect(formatDiscountMultiplier(0)).toBe('0x')
    expect(formatDiscountPercent(0)).toBe('100')
  })
})

describe('ModelCard discount display', () => {
  it('shows discounted prices, strikethrough originals (skipping free cache), and badge for token models', () => {
    render(
      <ModelCard
        model={pricingModel({ cache_ratio: 0 })}
        onClick={vi.fn()}
        tokenUnit='M'
      />
    )
    expect(screen.getByText('Input').parentElement).toHaveTextContent(
      /\$1\s*\/\s*1M/
    )
    expect(screen.getByText('Output').parentElement).toHaveTextContent(
      /\$3\s*\/\s*1M/
    )
    expect(screen.getByText('Cached').parentElement).toHaveTextContent(
      /\$0\s*\/\s*1M/
    )
    const originals = screen.getAllByRole('deletion')
    expect(originals).toHaveLength(2)
    expect(originals[0]).toHaveTextContent('$2')
    expect(originals[1]).toHaveTextContent('$6')
    const cachedElement = screen.getByText('Cached').parentElement
    if (!cachedElement) {
      throw new Error('Expected Cached price container')
    }
    expect(
      within(cachedElement).queryByRole('deletion')
    ).not.toBeInTheDocument()
    expect(screen.getByText('0.5x · 50% OFF')).toBeVisible()
  })

  it('shows original price and discount badge for discounted per-request models', () => {
    render(
      <ModelCard
        model={pricingModel({ quota_type: 1, model_price: 0.4 })}
        onClick={vi.fn()}
      />
    )
    expect(screen.getByText('$0.2')).toBeVisible()
    expect(screen.getByRole('deletion')).toHaveTextContent('$0.4')
    expect(screen.getByText('0.5x · 50% OFF')).toBeVisible()
  })

  it('shows strikethrough range, example original price, and badge for task models', () => {
    render(
      <ModelCard
        model={pricingModel({
          billing_mode: 'tiered_expr',
          billing_expr:
            'u("mode") == "pro" ? tier("pro", u("seconds") * 0.8) : tier("std", u("seconds") * 0.4)',
          billing_usage_schema: {
            seconds: { type: 'number', unit: 'second' },
            mode: { enum: ['std', 'pro'] },
          },
          billing_usage_examples: [
            { label: '5s clip', facts: { seconds: 5, mode: 'std' } },
          ],
        })}
        onClick={vi.fn()}
      />
    )
    expect(screen.getByText('$0.2 – $0.4')).toBeVisible()
    expect(
      screen.getByRole('deletion', { name: 'Original price $0.4 – $0.8' })
    ).toHaveTextContent('$0.4 – $0.8')
    expect(screen.getByText(/5s clip ≈ \$1/)).toBeVisible()
    expect(
      screen.getByRole('deletion', { name: 'Original price $2' })
    ).toHaveTextContent('$2')
    expect(screen.getByText('0.5x · 50% OFF')).toBeVisible()
  })

  it('shows range and partial discount badges for multi-provider variants with mixed ratios', () => {
    const schema = { seconds: { type: 'number', unit: 'second' } } as const
    const { rerender } = render(
      <ModelCard
        model={pricingModel({
          group_ratio: { low: 0.5, mid: 0.8, std: 1 },
          billing_plugin_variants: [
            {
              plugin_key: 'alpha',
              plugin_name: 'Alpha',
              enable_groups: ['low'],
              billing_expr: 'tier("base", u("seconds") * 1)',
              billing_usage_schema: schema,
            },
            {
              plugin_key: 'beta',
              plugin_name: 'Beta',
              enable_groups: ['mid'],
              billing_expr: 'tier("base", u("seconds") * 1)',
              billing_usage_schema: schema,
            },
          ],
        })}
        onClick={vi.fn()}
      />
    )
    expect(screen.getByText('0.5x–0.8x')).toBeVisible()
    expect(
      screen.getByRole('deletion', { name: 'Original price $1' })
    ).toHaveTextContent('$1')

    rerender(
      <ModelCard
        model={pricingModel({
          group_ratio: { low: 0.5, mid: 0.8, std: 1 },
          billing_plugin_variants: [
            {
              plugin_key: 'alpha',
              plugin_name: 'Alpha',
              enable_groups: ['low'],
              billing_expr: 'tier("base", u("seconds") * 1)',
              billing_usage_schema: schema,
            },
            {
              plugin_key: 'gamma',
              plugin_name: 'Gamma',
              enable_groups: ['std'],
              billing_expr: 'tier("base", u("seconds") * 1)',
              billing_usage_schema: schema,
            },
          ],
        })}
        onClick={vi.fn()}
      />
    )
    expect(screen.getByText('From 0.5x · 50% OFF')).toBeVisible()
  })

  it('shows combined group and recharge discount factor with breakdown label', () => {
    render(
      <ModelCard
        model={pricingModel()}
        onClick={vi.fn()}
        showRechargePrice
        priceRate={3}
        usdExchangeRate={6}
      />
    )
    expect(screen.getByText('0.25x · 75% OFF')).toHaveAttribute(
      'aria-label',
      'Group ratio 0.5x × Recharge ratio 0.5x = 0.25x (75% OFF)'
    )
  })

  it('hides strikethrough and badge when not discounted or base price is zero', () => {
    const { rerender } = render(
      <ModelCard
        model={pricingModel({
          enable_groups: ['default', 'premium'],
          group_ratio: { default: 1, premium: 3 },
        })}
        onClick={vi.fn()}
      />
    )
    expect(screen.queryByRole('deletion')).not.toBeInTheDocument()
    expect(screen.queryByText(/OFF/)).not.toBeInTheDocument()

    rerender(
      <ModelCard
        model={pricingModel({ quota_type: 1, model_price: 0 })}
        onClick={vi.fn()}
      />
    )
    expect(screen.queryByRole('deletion')).not.toBeInTheDocument()
    expect(screen.queryByText(/OFF/)).not.toBeInTheDocument()
  })

  it('translates badge and original price accessible labels when switching to zhCN', async () => {
    i18next.addResourceBundle(
      'zhCN',
      'translation',
      zhLocale.translation,
      true,
      true
    )
    try {
      render(<ModelCard model={pricingModel()} onClick={vi.fn()} />)
      await act(() => i18next.changeLanguage('zhCN'))
      expect(screen.getByText('0.5x · 优惠 50%')).toBeVisible()
      expect(screen.getByRole('deletion', { name: '原价 $2' })).toBeVisible()
    } finally {
      await act(() => i18next.changeLanguage('en'))
      i18next.removeResourceBundle('zhCN', 'translation')
    }
  })
})

describe('PricingTable discount display', () => {
  it('shows symbolless originals in ModelPriceCell, currency originals in CachedPriceCell, and omits them on non-discounted rows', () => {
    const discounted = pricingModel({
      id: 1,
      model_name: 'discounted-row',
      cache_ratio: 0.2,
    })
    const regular = pricingModel({
      id: 2,
      model_name: 'regular-row',
      cache_ratio: 0.2,
      enable_groups: ['default'],
      group_ratio: { default: 1 },
    })
    render(
      <QueryClientProvider client={queryClient}>
        <PricingTable models={[discounted, regular]} />
      </QueryClientProvider>
    )
    const rows = screen.getAllByRole('row')
    const discountedRow = rows[1]
    const regularRow = rows[2]

    expect(
      within(discountedRow).getByRole('deletion', { name: 'Original price 2' })
    ).toHaveTextContent('2')
    expect(
      within(discountedRow).getByRole('deletion', { name: 'Original price 6' })
    ).toHaveTextContent('6')
    expect(
      within(discountedRow).getByRole('deletion', {
        name: 'Original price $0.4',
      })
    ).toHaveTextContent('$0.4')
    expect(within(discountedRow).getByText('0.5x · 50% OFF')).toBeVisible()

    expect(within(regularRow).queryByRole('deletion')).not.toBeInTheDocument()
    expect(within(regularRow).queryByText(/OFF/)).not.toBeInTheDocument()
  })
})

describe('ModelDetailsContent discount display', () => {
  it('shows recharge discount in Base Price and per-group discount badges for token models', () => {
    const groupRatio = { free: 0, discount: 0.5, default: 1, premium: 3 }
    const model = pricingModel({
      enable_groups: ['free', 'discount', 'default', 'premium'],
      group_ratio: groupRatio,
      cache_ratio: 0.25,
    })
    const usableGroup = {
      free: { desc: 'Free', ratio: 0 },
      discount: { desc: 'Discount', ratio: 0.5 },
      default: { desc: 'Default', ratio: 1 },
      premium: { desc: 'Premium', ratio: 3 },
    }
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ModelDetailsContent
          model={model}
          groupRatio={groupRatio}
          usableGroup={usableGroup}
          endpointMap={{}}
          autoGroups={[]}
          priceRate={1}
          usdExchangeRate={1}
          tokenUnit='M'
          showRechargePrice={false}
        />
      </QueryClientProvider>
    )
    const baseSection = screen.getByRole('heading', {
      name: 'Base Price',
    }).parentElement
    if (!baseSection) {
      throw new Error('Expected Base Price section')
    }
    expect(within(baseSection).queryByRole('deletion')).not.toBeInTheDocument()
    expect(within(baseSection).queryByText(/OFF/)).not.toBeInTheDocument()

    expect(screen.getByText('0x · 100% OFF')).toBeVisible()
    expect(screen.getByText('0.5x · 50% OFF')).toBeVisible()
    expect(screen.getByText('1x')).toBeVisible()
    expect(screen.getByText('3x')).toBeVisible()

    rerender(
      <QueryClientProvider client={queryClient}>
        <ModelDetailsContent
          model={model}
          groupRatio={groupRatio}
          usableGroup={usableGroup}
          endpointMap={{}}
          autoGroups={[]}
          priceRate={3}
          usdExchangeRate={6}
          tokenUnit='M'
          showRechargePrice
        />
      </QueryClientProvider>
    )
    const rechargeBaseHeader = screen.getByRole('heading', {
      name: 'Base Price',
    }).parentElement
    if (!rechargeBaseHeader?.parentElement) {
      throw new Error('Expected Base Price recharge header and section')
    }
    expect(within(rechargeBaseHeader).getByText('0.5x · 50% OFF')).toBeVisible()
    const rechargeBaseSection = rechargeBaseHeader.parentElement
    expect(
      within(rechargeBaseSection).getByRole('deletion', {
        name: 'Original price $2',
      })
    ).toBeVisible()
  })

  it('shows discount badges and strikethrough originals for dynamic group pricing tables', () => {
    const groupRatio = { discount: 0.5, default: 1 }
    const model = pricingModel({
      enable_groups: ['discount', 'default'],
      group_ratio: groupRatio,
      billing_mode: 'tiered_expr',
      billing_expr: 'tier("base", u("seconds") * 0.4)',
      billing_usage_schema: { seconds: { type: 'number', unit: 'second' } },
      billing_usage_examples: [{ label: '5s clip', facts: { seconds: 5 } }],
    })
    render(
      <QueryClientProvider client={queryClient}>
        <ModelDetailsContent
          model={model}
          groupRatio={groupRatio}
          usableGroup={{
            discount: { desc: 'Discount', ratio: 0.5 },
            default: { desc: 'Default', ratio: 1 },
          }}
          endpointMap={{}}
          autoGroups={[]}
          priceRate={1}
          usdExchangeRate={1}
          tokenUnit='M'
        />
      </QueryClientProvider>
    )
    const groupSection = screen.getByRole('heading', {
      name: 'Pricing by Group',
    }).parentElement
    if (!groupSection) {
      throw new Error('Expected Pricing by Group section')
    }
    expect(within(groupSection).getByText('0.5x · 50% OFF')).toBeVisible()
    expect(within(groupSection).getByText('1x')).toBeVisible()
    expect(
      within(groupSection).getByRole('deletion', {
        name: 'Original price $0.4',
      })
    ).toHaveTextContent('$0.4')
    expect(
      within(groupSection).getByRole('deletion', {
        name: 'Original price $2',
      })
    ).toHaveTextContent('$2')
  })
})
