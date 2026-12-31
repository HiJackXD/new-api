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
export const DISCOUNT_EPSILON = 1e-9

export type PriceDiscountInfo = {
  effectiveMultiplier: number
  maxEffectiveMultiplier?: number
  groupRatio: number
  rechargeMultiplier: number
  savingsPercent: number
}

export function getRechargeMultiplier(
  showRechargePrice = false,
  priceRate = 1,
  usdExchangeRate = 1
): number {
  if (
    !showRechargePrice ||
    !Number.isFinite(priceRate) ||
    !Number.isFinite(usdExchangeRate) ||
    priceRate < 0 ||
    usdExchangeRate <= 0
  ) {
    return 1
  }
  return priceRate / usdExchangeRate
}

export function getPriceDiscountInfo(params: {
  groupRatio: number
  showRechargePrice?: boolean
  priceRate?: number
  usdExchangeRate?: number
  maxGroupRatio?: number
}): PriceDiscountInfo | null {
  const normalizedGroupRatio =
    Number.isFinite(params.groupRatio) && params.groupRatio >= 0
      ? params.groupRatio
      : 1
  const rechargeMultiplier = getRechargeMultiplier(
    params.showRechargePrice,
    params.priceRate,
    params.usdExchangeRate
  )
  const effectiveMultiplier = normalizedGroupRatio * rechargeMultiplier

  if (
    !Number.isFinite(effectiveMultiplier) ||
    effectiveMultiplier < 0 ||
    effectiveMultiplier >= 1 - DISCOUNT_EPSILON
  ) {
    return null
  }

  let maxEffectiveMultiplier: number | undefined
  if (
    params.maxGroupRatio !== undefined &&
    Number.isFinite(params.maxGroupRatio) &&
    params.maxGroupRatio >= normalizedGroupRatio &&
    params.maxGroupRatio - normalizedGroupRatio > DISCOUNT_EPSILON
  ) {
    maxEffectiveMultiplier = params.maxGroupRatio * rechargeMultiplier
  }

  const savingsPercent = Math.min(
    100,
    Math.max(0, (1 - effectiveMultiplier) * 100)
  )

  return {
    effectiveMultiplier,
    ...(maxEffectiveMultiplier !== undefined ? { maxEffectiveMultiplier } : {}),
    groupRatio: normalizedGroupRatio,
    rechargeMultiplier,
    savingsPercent,
  }
}

export function formatDiscountMultiplier(multiplier: number): string {
  if (multiplier <= 0) return '0x'
  const rounded = Number(multiplier.toFixed(3))
  if (rounded >= 1 && multiplier < 1) return '0.999x'
  if (rounded <= 0 && multiplier > 0) return '<0.001x'
  const formatted = rounded
    .toFixed(3)
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
  return `${formatted}x`
}

export function formatDiscountPercent(effectiveMultiplier: number): string {
  if (effectiveMultiplier <= 0) return '100'
  const raw = (1 - effectiveMultiplier) * 100
  if (raw >= 99.95) return '99.9'
  if (raw < 1) return Math.max(0.1, Number(raw.toFixed(1))).toString()
  return Number(raw.toFixed(1)).toString()
}
