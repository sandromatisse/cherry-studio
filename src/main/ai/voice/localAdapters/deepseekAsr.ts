import { randomUUID } from 'node:crypto'

import type { TranscriptionModelV3 } from '@ai-sdk/provider'
import { net } from 'electron'

import type { TranscriptionOptions } from '@cherrystudio/ai-core'
import { loggerService } from '@logger'
import { providerService } from '@main/data/services/ProviderService'
import { DEEPSEEK_ASR_MODEL_ID, LOCAL_VOICE_MODELS, VoiceModelSupport } from '@shared/ai/localVoice'
import type { VoiceErrorReason } from '@shared/ipc/errors/voice'

import type { LocalVoiceStatus, TranscriptionModelDefinition } from '../voiceModelTypes'
import { checkAbort, VoiceRuntimeError } from '../VoiceRuntimeError'
import { inspectCanonicalWav } from './inspectCanonicalWav'
import { decodeVoiceRecording } from './recordingDecoder'
import { completeTranscriptionOperation } from './sdkOperations'
import { normalizeFailure } from './systemSpeech'

const logger = loggerService.withContext('DeepseekAsr')

const DEEPSEEK_PROVIDER_ID = 'deepseek'
const ASR_URL = 'https://api.deepseek.com/v1/tools/asr'
const BYTES_PER_SECOND = 32_000
/** DeepSeek accepts at most 120 seconds per request; the margin keeps rounding on their side harmless. */
const WINDOW_BYTES = 110 * BYTES_PER_SECOND
const REQUEST_TIMEOUT_MS = 90_000

/** The enabled DeepSeek key, or null when the user has none. Reads the database only. */
export function deepseekAsrKey(): string | null {
  try {
    if (!providerService.getByProviderId(DEEPSEEK_PROVIDER_ID).isEnabled) return null
    const key = providerService.resolveApiKey(DEEPSEEK_PROVIDER_ID).value.trim()
    return key || null
  } catch {
    return null
  }
}

function wavHeader(dataBytes: number): Uint8Array {
  const header = new Uint8Array(44)
  const view = new DataView(header.buffer)
  const ascii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index++) header[offset + index] = text.charCodeAt(index)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16_000, true)
  view.setUint32(28, BYTES_PER_SECOND, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, dataBytes, true)
  return header
}

/** Splits 16 kHz mono PCM16 WAV into standalone WAV files that each fit one DeepSeek request. */
export function splitWavForDeepseek(wav: Uint8Array, windowBytes = WINDOW_BYTES): Uint8Array[] {
  const { dataOffset, dataBytes } = inspectCanonicalWav(wav)
  const windows: Uint8Array[] = []
  for (let start = 0; start < dataBytes; start += windowBytes) {
    const length = Math.min(windowBytes, dataBytes - start)
    const window = new Uint8Array(44 + length)
    window.set(wavHeader(length), 0)
    window.set(wav.subarray(dataOffset + start, dataOffset + start + length), 44)
    windows.push(window)
  }
  return windows
}

/** One multipart/form-data body with the audio in the `file` field. */
export function deepseekAsrBody(wav: Uint8Array, boundary: string): Uint8Array {
  const encoder = new TextEncoder()
  const head = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`
  )
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`)
  const body = new Uint8Array(head.byteLength + wav.byteLength + tail.byteLength)
  body.set(head, 0)
  body.set(wav, head.byteLength)
  body.set(tail, head.byteLength + wav.byteLength)
  return body
}

export function deepseekAsrFailure(status: number): VoiceErrorReason {
  if (status === 400 || status === 413) return 'invalid_audio'
  if (status === 408 || status === 504) return 'timeout'
  if (status === 429 || status === 503) return 'busy'
  if (status === 401 || status === 402 || status === 403) return 'model_required'
  return 'operation_failed'
}

export type DeepseekAsrRequest = (
  body: Uint8Array,
  contentType: string,
  apiKey: string,
  signal: AbortSignal
) => Promise<{ status: number; text: string }>

const requestDeepseek: DeepseekAsrRequest = async (body, contentType, apiKey, signal) => {
  const response = await net.fetch(ASR_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': contentType, Accept: 'application/json' },
    body: body as BodyInit,
    signal
  })
  return { status: response.status, text: await response.text() }
}

/** Transcribes each window in order and joins the pieces with a space. */
export async function transcribeWithDeepseek(
  windows: Uint8Array[],
  apiKey: string,
  signal: AbortSignal | undefined,
  request: DeepseekAsrRequest = requestDeepseek
): Promise<string> {
  const pieces: string[] = []
  for (const window of windows) {
    checkAbort(signal)
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const boundary = `----matisse${randomUUID().replaceAll('-', '')}`
    let response: { status: number; text: string }
    try {
      response = await request(
        deepseekAsrBody(window, boundary),
        `multipart/form-data; boundary=${boundary}`,
        apiKey,
        combined
      )
    } catch (error) {
      checkAbort(signal)
      if (timeout.aborted) throw new VoiceRuntimeError('timeout')
      logger.warn('DeepSeek speech recognition request failed', { error })
      throw new VoiceRuntimeError('operation_failed')
    }
    if (response.status < 200 || response.status >= 300) {
      logger.warn('DeepSeek speech recognition refused the audio', { status: response.status })
      throw new VoiceRuntimeError(deepseekAsrFailure(response.status))
    }
    let text: unknown
    try {
      text = (JSON.parse(response.text) as { text?: unknown }).text
    } catch {
      throw new VoiceRuntimeError('operation_failed')
    }
    if (typeof text !== 'string') throw new VoiceRuntimeError('operation_failed')
    if (text.trim()) pieces.push(text.trim())
  }
  return pieces.join(' ')
}

function getDeepseekAsrStatus(): LocalVoiceStatus {
  return deepseekAsrKey() ? { status: 'ready' } : { status: 'not_installed', reason: 'model_required' }
}

export function createDeepseekTranscriptionModel(_options: TranscriptionOptions): TranscriptionModelV3 {
  return {
    specificationVersion: 'v3',
    provider: 'local-voice',
    modelId: DEEPSEEK_ASR_MODEL_ID,
    async doGenerate(input) {
      if (!(input.audio instanceof Uint8Array)) throw new VoiceRuntimeError('invalid_audio')
      const audio = input.audio
      const isWebm = ['audio/webm', 'audio/webm;codecs=opus'].includes(input.mediaType)
      const wavMetadata = input.mediaType === 'audio/wav' ? inspectCanonicalWav(audio) : undefined
      if (!isWebm && !wavMetadata) throw new VoiceRuntimeError('invalid_audio')
      const apiKey = deepseekAsrKey()
      if (!apiKey) throw new VoiceRuntimeError('model_required')
      try {
        const decoded = wavMetadata
          ? { wav: audio, durationSeconds: wavMetadata.durationSeconds }
          : await decodeVoiceRecording(audio, input.abortSignal)
        checkAbort(input.abortSignal)
        const text = await transcribeWithDeepseek(splitWavForDeepseek(decoded.wav), apiKey, input.abortSignal)
        return {
          text,
          segments: [],
          language: undefined,
          durationInSeconds: decoded.durationSeconds,
          warnings: [],
          response: { timestamp: new Date(), modelId: DEEPSEEK_ASR_MODEL_ID }
        }
      } catch (error) {
        throw normalizeFailure(error, input.abortSignal)
      }
    }
  }
}

export const deepseekTranscriptionDefinition: TranscriptionModelDefinition = {
  id: DEEPSEEK_ASR_MODEL_ID,
  adapterId: 'deepseek',
  support: () => VoiceModelSupport.Supported,
  describe: () => ({
    ...LOCAL_VOICE_MODELS.find((model) => model.id === DEEPSEEK_ASR_MODEL_ID)!,
    localeSelection: null,
    resourceOperations: []
  }),
  status: (_options, signal) => {
    checkAbort(signal)
    return getDeepseekAsrStatus()
  },
  locales: async () => ({ supported: [], installed: [] }),
  transcriptionOperations: [completeTranscriptionOperation(createDeepseekTranscriptionModel)]
}
