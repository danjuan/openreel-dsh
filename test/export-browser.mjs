import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function decode(file) {
  // No seek, range, padding filter or resampling. Count what a decoder
  // actually delivers, including any unwanted priming or final AAC frames.
  const data = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-f', 'f32le', '-'],
    { maxBuffer: 8 * 1024 * 1024 })
  return new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
}

export function checkAacTiming(file, seconds, firstHz, lastHz = firstHz, reference) {
  const { streams, format } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams',
    '-show_format', '-of', 'json', file]))
  const video = streams.find(s => s.codec_type === 'video')
  const audio = streams.find(s => s.codec_type === 'audio')
  assert.equal(audio.codec_name, 'aac')
  const rate = Number(audio.sample_rate)
  assert.equal(rate, 48000)
  for (const track of [video, audio, format]) {
    assert.equal(Number(track.start_time), 0, file)
    assert.equal(Number(track.duration), seconds, file)
  }
  const pcm = decode(file)
  assert.equal(pcm.length, seconds * rate, 'Decoded AAC sample count: ' + file)
  for (const edge of [pcm.subarray(0, 1024), pcm.subarray(-1024)]) {
    const rms = Math.sqrt(edge.reduce((total, value) => total + value * value, 0) / edge.length)
    assert.ok(rms > 0.01, 'Missing sound at an edit boundary: ' + file)
  }
  for (const [start, expected] of [[rate * 0.025, firstHz], [pcm.length - rate * 0.2, lastHz]]) {
    const part = pcm.subarray(start, start + rate * 0.2)
    const hz = part.reduce((n, y, i) => n + Number(y > 0 && part[i - 1] <= 0), 0) * 5
    assert.ok(Math.abs(hz - expected) <= 10, file + ' expected ' + expected + ' Hz, found ' + hz)
  }
  if (reference) {
    assert.equal(pcm.length, reference.length)
    // The WAV export is the same mix before AAC compression. Compare local
    // waveform phase through both tones, their join and the two endpoints.
    for (let start = 0; start < pcm.length; start += 4096) {
      let dot = 0, power = 0, refPower = 0
      for (let i = start; i < Math.min(start + 4096, pcm.length); i++) {
        dot += pcm[i] * reference[i]
        power += pcm[i] ** 2
        refPower += reference[i] ** 2
      }
      assert.ok(dot / Math.sqrt(power * refPower) > 0.99, file + ' drift at sample ' + start)
    }
  }
  console.log('MP4 timing and decoded boundaries verified', { seconds, samples: pcm.length, firstHz, lastHz })
}

function checkAudio(file, streams) {
  assert.equal(streams.length, 1)
  const [audio] = streams
  assert.equal(audio.codec_name, 'pcm_s24le')
  assert.equal(audio.channels, 2)
  assert.equal(Number(audio.sample_rate), 48000)
  assert.equal(Number(audio.duration), 7)
  for (const [time, expected] of [['1', 400], ['4', 660]]) {
    const data = execFileSync('ffmpeg', ['-loglevel', 'error', '-ss', time, '-i', file,
      '-t', '0.5', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'])
    const samples = new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4)
    const hz = samples.reduce((n, y, i) => n + (y > 0 && samples[i-1] <= 0 ? 2 : 0), 0)
    assert.ok(Math.abs(hz - expected) < 8, 'Unexpected WAV audio at ' + time)
  }
}

// Use the same two-clip timeline and checks as the preceding toolbar export.
// Observe the browser downloads independently of the tool's progress report.
export async function testAgentExports({ page, editor, execute, artifacts, trimmed, checkMovie }) {
  const revision = trimmed.revision
  const idle = () => editor.locator('.dsh-tools[aria-busy="false"]').waitFor()
  const send = (operation, data) => execute({ action: 'export', operation, ...data })
  async function finished(jobId, expected) {
    const deadline = Date.now() + 90000
    for (;;) {
      const result = await send('status', { jobId })
      assert.equal(result.revision, revision)
      assert.equal(result.sourceRevision, revision)
      assert.ok(result.progress >= 0 && result.progress <= 100)
      if (!['running', 'cancelling'].includes(result.status)) {
        assert.equal(result.status, expected)
        if (expected === 'download_started') assert.equal(result.progress, 100)
        await idle()
        return
      }
      assert.ok(Date.now() < deadline, 'Export did not finish')
      await delay(100)
    }
  }
  const downloads = []
  const record = item => downloads.push(item)
  page.on('download', record)
  try {
    await assert.rejects(send('start', { expectedRevision: revision - 1 }), /current/)
    const cancelled = await send('start', { expectedRevision: revision })
    assert.equal(cancelled.status, 'running')
    await send('cancel', { jobId: cancelled.jobId })
    await finished(cancelled.jobId, 'cancelled')
    assert.equal(downloads.length, 0)
    for (const options of [{ preset: 'mp4' }, { preset: 'custom', params: { width: 320, height: 180, frameRate: 30 } },
      { preset: 'wav' }]) {
      const plan = await send('plan', options)
      assert.equal(plan.status, 'planned')
      assert.equal(plan.ready, true)
      assert.equal(plan.wasAdjusted, false)
      const [download, job] = await Promise.all([
        page.waitForEvent('download', { timeout: 90000 }),
        send('start', { ...options, expectedRevision: revision }).then(async job => {
          assert.equal(job.status, 'running')
          assert.deepEqual(job.settings, plan.settings)
          await finished(job.jobId, 'download_started')
          return job
        }),
      ])
      const suffix = '.' + job.settings.format
      assert.ok(download.suggestedFilename().endsWith(suffix))
      const file = join(artifacts, 'agent-' + options.preset + suffix)
      await download.saveAs(file)
      const { streams } = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]))
      if (options.preset === 'wav') checkAudio(file, streams)
      else {
        checkMovie(file)
        const video = streams.find(stream => stream.codec_type === 'video')
        assert.equal(video.width, job.settings.width)
        assert.equal(video.height, job.settings.height)
      }
      assert.deepEqual(await execute({ action: 'read' }), trimmed)
    }
    assert.equal(downloads.length, 3)
    const reference = decode(join(artifacts, 'agent-wav.wav'))
    for (const file of ['export.mp4', 'agent-mp4.mp4', 'agent-custom.mp4']) {
      checkAacTiming(join(artifacts, file), 7, 400, 660, reference)
    }
    console.log('Agent cancellation, MP4, custom video and WAV downloads verified against the same manual edit.')
  } finally {
    page.off('download', record)
  }
}
