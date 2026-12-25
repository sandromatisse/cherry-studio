import { describe, expect, it, vi } from 'vitest'

vi.mock('@main/data/services/ProviderService', () => ({
  providerService: { getByProviderId: vi.fn(), resolveApiKey: vi.fn() }
}))
vi.mock('electron', () => ({ net: { fetch: vi.fn() } }))

import {
  deepseekAsrBody,
  deepseekAsrFailure,
  splitWavForDeepseek,
  transcribeWithDeepseek,
  type DeepseekAsrRequest
} from '../deepseekAsr'
import { inspectCanonicalWav } from '../inspectCanonicalWav'

function canonicalWav(samples: number): Uint8Array {
  const dataBytes = samples * 2
  const wav = new Uint8Array(44 + dataBytes)
  const view = new DataView(wav.buffer)
  const ascii = (offset: number, text: string) => [...text].forEach((c, i) => (wav[offset + i] = c.charCodeAt(0)))
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16_000, true)
  view.setUint32(28, 32_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, dataBytes, true)
  for (let index = 0; index < dataBytes; index++) wav[44 + index] = index % 251
  return wav
}

describe('DeepSeek speech recognition', () => {
  it('splits long audio into valid WAV windows that keep every sample in order', () => {
    const wav = canonicalWav(10)
    const windows = splitWavForDeepseek(wav, 8)

    expect(windows.map((window) => inspectCanonicalWav(window).dataBytes)).toEqual([8, 8, 4])
    const joined = windows.flatMap((window) => [...window.subarray(44)])
    expect(joined).toEqual([...wav.subarray(44)])
  })

  it('sends each window as the multipart file field and joins the transcripts', async () => {
    const seen: string[] = []
    const request: DeepseekAsrRequest = async (body, contentType, apiKey) => {
      const boundary = contentType.split('boundary=')[1]
      const text = new TextDecoder('latin1').decode(body)
      expect(
        text.startsWith(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"`)
      ).toBe(true)
      expect(text.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true)
      expect(apiKey).toBe('key')
      seen.push(text)
      return { status: 200, text: JSON.stringify({ text: ` parte ${seen.length} ` }) }
    }

    const text = await transcribeWithDeepseek(splitWavForDeepseek(canonicalWav(10), 8), 'key', undefined, request)

    expect(text).toBe('parte 1 parte 2 parte 3')
  })

  it('reports a refused request with the matching voice reason', async () => {
    const request: DeepseekAsrRequest = async () => ({ status: 401, text: '{}' })

    await expect(transcribeWithDeepseek([canonicalWav(4)], 'key', undefined, request)).rejects.toMatchObject({
      reason: 'model_required'
    })
    expect(deepseekAsrFailure(413)).toBe('invalid_audio')
    expect(deepseekAsrFailure(429)).toBe('busy')
    expect(deepseekAsrFailure(504)).toBe('timeout')
  })

  it('builds a body whose file part is the exact audio', () => {
    const wav = canonicalWav(3)
    const body = deepseekAsrBody(wav, 'b')
    const head = new TextEncoder().encode(
      '--b\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n'
    ).byteLength

    expect([...body.subarray(head, head + wav.byteLength)]).toEqual([...wav])
  })
})
