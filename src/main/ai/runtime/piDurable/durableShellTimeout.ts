import type { createBashTool } from '@earendil-works/pi-durable/tools'

import { PI_SHELL_TIMEOUT_SECONDS } from './piShellTimeout'

type ShellTool = ReturnType<typeof createBashTool>

/**
 * @param defaultSeconds The limit of an unmanaged call that names none. PowerShell has no background mode, so it
 * gets a longer one than Bash: a cold Gradle or npm build would otherwise be killed halfway.
 */
export function withDurableShellTimeout<T extends ShellTool>(
  tool: T,
  canManage: () => boolean = () => false,
  defaultSeconds: number = PI_SHELL_TIMEOUT_SECONDS
): T {
  const managed = canManage()
  const properties = tool.parameters.properties as Record<string, object>
  const timeoutDescription = managed
    ? 'Optional execution limit in seconds from launch, including background time. No default execution limit.'
    : `Timeout in seconds (default: ${defaultSeconds})`
  return {
    ...tool,
    description: managed
      ? `${tool.description} Foreground waits up to ${PI_SHELL_TIMEOUT_SECONDS} seconds, then continues in the background. ${timeoutDescription} Use shell_task_list, shell_task_read and shell_task_stop to track or stop tasks. Confirm completion before using results.`
      : `${tool.description} Commands default to a ${defaultSeconds}-second timeout; set timeout explicitly for longer work.`,
    parameters: {
      ...tool.parameters,
      properties: {
        ...properties,
        timeout: { ...properties.timeout, description: timeoutDescription }
      }
    },
    execute: (args, api, context) =>
      tool.execute(canManage() ? args : { ...args, timeout: args.timeout ?? defaultSeconds }, api, context)
  }
}
