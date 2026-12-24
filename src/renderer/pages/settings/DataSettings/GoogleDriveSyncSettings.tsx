import dayjs from 'dayjs'
import { Loader2, LogIn, LogOut, RefreshCw } from 'lucide-react'
import type { FC } from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, RowFlex } from '@cherrystudio/ui'
import {
  SettingDescription,
  SettingDivider,
  SettingGroup,
  SettingHelpText,
  SettingRow,
  SettingRowTitle,
  SettingsPageHeader
} from '@renderer/components/SettingsPrimitives'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { settingsFlatDividerClassName } from '@renderer/pages/settings/settingsStyles'
import { toast } from '@renderer/services/toast'
import type { MatisseSyncStatus } from '@shared/ipc/schemas/matisseSync'

import { dataSettingsFirstGroupClassName } from './dataSettingsStyles'

/** Matisse Studio: Google sign-in and conversation sync with the phone through Google Drive. */
const GoogleDriveSyncSettings: FC = () => {
  const { t } = useTranslation()
  const [status, setStatus] = useState<MatisseSyncStatus | null>(null)
  const [signingIn, setSigningIn] = useState(false)

  useEffect(() => {
    void ipcApi.request('matisse_sync.get_status').then(setStatus)
  }, [])
  useIpcOn('matisse_sync.status_changed', setStatus)

  const signIn = async () => {
    setSigningIn(true)
    try {
      await ipcApi.request('matisse_sync.sign_in')
    } catch (error) {
      toast.error(
        t('settings.data.google_drive.sign_in_failed', {
          reason: error instanceof Error ? error.message : String(error)
        })
      )
    } finally {
      setSigningIn(false)
    }
  }

  if (!status) return null
  const error =
    status.lastError === 'sign-in-required'
      ? t('settings.data.google_drive.sign_in_again')
      : status.lastError
        ? t('settings.data.google_drive.error', { reason: status.lastError })
        : null

  return (
    <>
      <SettingsPageHeader className="mb-5" title={t('settings.data.google_drive.title')} />
      <SettingGroup variant="plain" className={dataSettingsFirstGroupClassName}>
        <SettingDescription>{t('settings.data.google_drive.footer')}</SettingDescription>
        <SettingDivider className={settingsFlatDividerClassName} />
        <SettingRow>
          <SettingRowTitle>{t('settings.data.google_drive.account')}</SettingRowTitle>
          <RowFlex className="items-center gap-2">
            {status.signedIn ? (
              <>
                <span className="text-muted-foreground text-sm">{status.email ?? status.name}</span>
                <Button
                  className="h-8"
                  variant="outline"
                  disabled={status.syncing}
                  onClick={() => void ipcApi.request('matisse_sync.sign_out')}>
                  <LogOut size={14} />
                  {t('settings.data.google_drive.sign_out')}
                </Button>
              </>
            ) : (
              <Button className="h-8" disabled={!status.available || signingIn} onClick={() => void signIn()}>
                {signingIn ? <Loader2 size={14} className="animate-spin" /> : <LogIn size={14} />}
                {t('settings.data.google_drive.sign_in')}
              </Button>
            )}
          </RowFlex>
        </SettingRow>
        {!status.available ? <SettingHelpText>{t('settings.data.google_drive.unavailable')}</SettingHelpText> : null}
        {signingIn ? <SettingHelpText>{t('settings.data.google_drive.waiting_browser')}</SettingHelpText> : null}
        {!status.signedIn ? <SettingHelpText>{t('settings.data.google_drive.privacy')}</SettingHelpText> : null}
        {status.signedIn ? (
          <>
            <SettingDivider className={settingsFlatDividerClassName} />
            <SettingRow>
              <SettingRowTitle>
                {status.lastSyncAt
                  ? t('settings.data.google_drive.last_sync', {
                      date: dayjs(status.lastSyncAt).format('DD/MM/YYYY HH:mm')
                    })
                  : t('settings.data.google_drive.never')}
              </SettingRowTitle>
              <Button
                className="h-8"
                variant="outline"
                disabled={status.syncing}
                onClick={() => void ipcApi.request('matisse_sync.sync_now').catch(() => undefined)}>
                <RefreshCw size={14} className={status.syncing ? 'animate-spin' : undefined} />
                {t('settings.data.google_drive.sync_now')}
              </Button>
            </SettingRow>
            {status.lastReport ? (
              <SettingHelpText>{t('settings.data.google_drive.report', status.lastReport)}</SettingHelpText>
            ) : null}
            {error ? <SettingHelpText className="text-destructive">{error}</SettingHelpText> : null}
          </>
        ) : null}
      </SettingGroup>
    </>
  )
}

export default GoogleDriveSyncSettings
