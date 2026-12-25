import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@cherrystudio/ui'
import { ipcApi } from '@renderer/ipc'
import type { ProviderBalance } from '@shared/ipc/schemas/matisseSync'

import { formatCost } from './usageDisplay'
import { UsagePanel, UsagePanelHeader, UsagePanelTitle } from './UsageSettingsPrimitives'

const PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek' },
  { id: 'openrouter', name: 'OpenRouter' }
] as const

type Row = { id: string; name: string; balance?: ProviderBalance; error?: string }

async function readRows(): Promise<Row[]> {
  const rows = await Promise.all(
    PROVIDERS.map(async ({ id, name }): Promise<Row | null> => {
      try {
        const balance = await ipcApi.request('matisse_sync.provider_balance', { providerId: id })
        return balance ? { id, name, balance } : null
      } catch (error) {
        return { id, name, error: error instanceof Error ? error.message : String(error) }
      }
    })
  )
  return rows.filter((row): row is Row => row !== null)
}

/** Credit left on the provider accounts, read from the providers themselves. */
export function ProviderBalances() {
  const { t } = useTranslation()
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let current = true
    void readRows().then((next) => {
      if (!current) return
      setRows(next)
      setLoading(false)
    })
    return () => {
      current = false
    }
  }, [])

  const refresh = useCallback(() => {
    setLoading(true)
    void readRows().then((next) => {
      setRows(next)
      setLoading(false)
    })
  }, [])

  if (rows.length === 0) return null
  return (
    <UsagePanel>
      <UsagePanelHeader>
        <UsagePanelTitle>{t('settings.usage.balance.title')}</UsagePanelTitle>
        <Button size="sm" variant="ghost" disabled={loading} onClick={refresh}>
          <RefreshCw className="size-3.5" aria-hidden />
          {t('settings.usage.balance.refresh')}
        </Button>
      </UsagePanelHeader>
      <div className="flex flex-wrap gap-6 px-4 pb-3">
        {rows.map((row) => (
          <div key={row.id} className="min-w-0">
            <div className="text-muted-foreground text-xs">{row.name}</div>
            <div className="font-semibold text-lg">
              {row.error !== undefined
                ? t('settings.usage.balance.failed', { reason: row.error })
                : row.balance && row.balance.available && row.balance.amounts.length > 0
                  ? row.balance.amounts.map((amount) => formatCost(amount.amount, amount.currency)).join(' · ')
                  : t('settings.usage.balance.empty')}
            </div>
          </div>
        ))}
      </div>
      <p className="px-4 pb-3 text-muted-foreground text-xs">{t('settings.usage.balance.hint')}</p>
    </UsagePanel>
  )
}
