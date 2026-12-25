import { type ReactElement, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Tooltip } from '@cherrystudio/ui'
import { useQuery } from '@renderer/data/hooks/useDataApi'
import { ipcApi } from '@renderer/ipc'
import { IS_MATISSE_BUILD } from '@renderer/utils/matisseBuild'
import {
  AI_USAGE_RECORD_AGGREGATE_MAX_LIMIT,
  type AiUsageRecordStatsResponse
} from '@shared/data/api/schemas/aiUsageRecords'
import { CURRENCY, type Model, parseUniqueModelId } from '@shared/data/types/model'
import type { ProviderBalance } from '@shared/ipc/schemas/matisseSync'

/** When this window's page loaded, which is when the user opened the app. */
const APP_OPENED_AT = Math.floor(Date.now() - performance.now())
const BALANCE_PROVIDERS: ReadonlySet<string> = new Set(['deepseek', 'openrouter'])

export interface ModelSpend {
  cost: number
  unpriced: boolean
}

/** The model's bucket in a per-model cost breakdown; nothing spent yet is zero. */
export function pickModelSpend(data: AiUsageRecordStatsResponse | undefined, model: Model): ModelSpend | undefined {
  if (!data) return undefined
  const modelId = parseUniqueModelId(model.id).modelId
  const bucket = data.buckets.find(
    (candidate) =>
      candidate.groupBy === 'model' && candidate.providerId === model.providerId && candidate.modelId === modelId
  )
  return { cost: bucket?.totalCost ?? 0, unpriced: (bucket?.unpricedRequestCount ?? 0) > 0 }
}

/** Money in the reader's language, with four decimals below one unit so small costs never read as zero. */
export function formatSpend(value: number, currency: string, locale: string): string {
  const digits = value > 0 && value < 1 ? 4 : 2
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    }).format(value)
  } catch {
    return `${value.toFixed(digits)} ${currency}`
  }
}

/** Start of the local day and month of `now`, in milliseconds. */
export function spendRanges(now: number, openedAt = APP_OPENED_AT) {
  const date = new Date(now)
  return {
    session: Math.min(openedAt, now),
    day: new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(),
    month: new Date(date.getFullYear(), date.getMonth(), 1).getTime()
  }
}

function SpendSummary({ model, label }: { model: Model; label: string }) {
  const { t, i18n } = useTranslation()
  const [now] = useState(() => Date.now())
  const ranges = useMemo(() => spendRanges(now), [now])
  const query = (from: number) => ({
    groupBy: 'model' as const,
    metric: 'cost' as const,
    currency: CURRENCY.USD,
    limit: AI_USAGE_RECORD_AGGREGATE_MAX_LIMIT,
    from,
    to: now
  })
  const session = pickModelSpend(useQuery('/ai-usage-records/stats', { query: query(ranges.session) }).data, model)
  const day = pickModelSpend(useQuery('/ai-usage-records/stats', { query: query(ranges.day) }).data, model)
  const month = pickModelSpend(useQuery('/ai-usage-records/stats', { query: query(ranges.month) }).data, model)
  const [balance, setBalance] = useState<ProviderBalance | null>(null)

  useEffect(() => {
    if (!BALANCE_PROVIDERS.has(model.providerId)) return
    let current = true
    ipcApi
      .request('matisse_sync.provider_balance', { providerId: model.providerId })
      .then((next) => current && setBalance(next))
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [model.providerId])

  const amount = (spend: ModelSpend | undefined) =>
    spend ? formatSpend(spend.cost, CURRENCY.USD, i18n.language) : t('matisse.spend.loading')
  const rows = [
    [t('matisse.spend.session'), amount(session)],
    [t('matisse.spend.today'), amount(day)],
    [t('matisse.spend.month'), amount(month)]
  ] as const
  const credit = balance?.amounts.map((entry) => formatSpend(entry.amount, entry.currency, i18n.language)).join(' · ')
  const unpriced = [session, day, month].some((spend) => spend?.unpriced)

  return (
    <div className="flex min-w-52 flex-col gap-1 text-xs">
      <div className="font-medium">{label}</div>
      {rows.map(([name, value]) => (
        <div key={name} className="flex justify-between gap-4">
          <span className="text-muted-foreground">{name}</span>
          <span className="tabular-nums">{value}</span>
        </div>
      ))}
      {credit ? (
        <div className="flex justify-between gap-4 border-border border-t pt-1">
          <span className="text-muted-foreground">{t('matisse.spend.credit')}</span>
          <span className="tabular-nums">{credit}</span>
        </div>
      ) : null}
      {unpriced ? <div className="text-muted-foreground">{t('matisse.spend.unpriced')}</div> : null}
    </div>
  )
}

/**
 * Matisse Studio: hovering the model name shows what it has cost since the app opened, today and this month,
 * and the credit left with the provider when it reports one. Other builds keep the plain label.
 */
export function ModelSpendTooltip({
  model,
  label,
  children
}: {
  model: Model | undefined
  label: string
  children: ReactElement
}) {
  if (!IS_MATISSE_BUILD || !model) return children
  return (
    <Tooltip asChild content={<SpendSummary model={model} label={label} />} delay={300} placement="top">
      {children}
    </Tooltip>
  )
}
