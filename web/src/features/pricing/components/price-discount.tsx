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
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

import {
  DISCOUNT_EPSILON,
  formatDiscountMultiplier,
  formatDiscountPercent,
  type PriceDiscountInfo,
} from '../lib/discount'

export function OriginalPrice(props: { value: string; className?: string }) {
  const { t } = useTranslation()
  return (
    <del
      aria-label={t('Original price {{price}}', { price: props.value })}
      className={cn(
        'text-muted-foreground/70 font-mono font-normal tabular-nums line-through',
        props.className
      )}
    >
      {props.value}
    </del>
  )
}

export function PriceDiscountBadge(props: {
  discount: PriceDiscountInfo
  compact?: boolean
  className?: string
}) {
  const { t } = useTranslation()
  const discount = props.discount
  const minRatioLabel = formatDiscountMultiplier(discount.effectiveMultiplier)
  const discountText = t('{{percent}}% OFF', {
    percent: formatDiscountPercent(discount.effectiveMultiplier),
  })

  let visibleLabel: string
  let title: string

  if (discount.maxEffectiveMultiplier !== undefined) {
    const maxRatioLabel = formatDiscountMultiplier(
      discount.maxEffectiveMultiplier
    )
    const range = `${minRatioLabel}–${maxRatioLabel}`
    if (discount.maxEffectiveMultiplier < 1 - DISCOUNT_EPSILON) {
      visibleLabel = range
    } else {
      visibleLabel = `${t('From {{ratio}}', { ratio: minRatioLabel })} · ${discountText}`
    }
    title = t('Discount factor {{range}} (up to {{discount}})', {
      range,
      discount: discountText,
    })
  } else {
    visibleLabel = `${minRatioLabel} · ${discountText}`
    const hasGroupRatio = Math.abs(discount.groupRatio - 1) > DISCOUNT_EPSILON
    const hasRechargeRatio =
      Math.abs(discount.rechargeMultiplier - 1) > DISCOUNT_EPSILON
    if (hasGroupRatio && hasRechargeRatio) {
      title = t(
        'Group ratio {{groupRatio}} × Recharge ratio {{rechargeRatio}} = {{totalRatio}} ({{discount}})',
        {
          groupRatio: formatDiscountMultiplier(discount.groupRatio),
          rechargeRatio: formatDiscountMultiplier(discount.rechargeMultiplier),
          totalRatio: minRatioLabel,
          discount: discountText,
        }
      )
    } else if (!hasGroupRatio) {
      title = t('Recharge ratio {{ratio}} ({{discount}})', {
        ratio: minRatioLabel,
        discount: discountText,
      })
    } else {
      title = t('Group ratio {{ratio}} ({{discount}})', {
        ratio: minRatioLabel,
        discount: discountText,
      })
    }
  }

  return (
    <Badge
      variant='outline'
      title={title}
      aria-label={title}
      className={cn(
        'border-success/30 bg-success/10 text-success font-mono font-semibold tabular-nums',
        props.compact ? 'h-4.5 px-1.5 text-[11px]' : 'h-5 px-1.5 text-xs',
        props.className
      )}
    >
      {visibleLabel}
    </Badge>
  )
}
