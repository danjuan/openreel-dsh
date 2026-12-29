// Compare the source decoder's timeline against the exported file, not just
// the mix against its AAC encoding. A delay on import shifts both equally.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { runAcceptance } from './accept-fixture.mjs'

const rate = 48000
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { maxBuffer: 16 * 1024 * 1024 })
const probe = (path, ...args) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', ...args, '-of', 'json', path]))
function decode(path) {
  const buffer = ffmpeg('-i', path, '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-')
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.byteLength / 4)
}

// Search ±100 ms independently in the first and last second of every clip.
// No phase ambiguity: each reference is a different band-limited noise signal.
function measure(source, mix, start, at, length = 0.5, range = rate / 10) {
  const base = Math.round(rate * start)
  const begin = Math.round(rate * at)
  const end = begin + Math.round(rate * length)
  assert.ok(end <= source.length && base + begin >= range && base + end + range <= mix.length)
  let energy = 0
  for (let i = begin; i < end; i += 6) energy += source[i] ** 2
  assert.ok(6 * energy / (end - begin) > 1e-4, 'Silent reference window')
  let best = { correlation: -1 }
  let peak = 0
  function check(offset) {
    let dot = 0, power = 0
    for (let i = begin; i < end; i += 6) {
      const sample = mix[base + i + offset]
      dot += sample * source[i]
      power += sample ** 2
    }
    const correlation = dot / Math.sqrt(energy * power)
    if (correlation > best.correlation) {
      peak = offset
      best = { correlation, delayMs: offset * 1000 / rate, gainDb: 10 * Math.log10(power / energy) }
    }
  }
  // Locate the peak to four samples, then refine it to one 48 kHz sample.
  for (let i = -range; i <= range; i += 4) check(i)
  const coarse = peak
  for (let i = Math.max(-range, coarse - 3); i <= Math.min(range, coarse + 3); i++) check(i)
  return best
}

function sample(dir, name, index, length, duration, hz) {
  const color = ['red', 'green', 'blue'][index]
  const file = join(dir, name + '-' + color + '.mp4')
  const extended = name === 'extended'
  // One compressed AAC frame still decodes to 1024 samples. Give the first
  // packet 2940 ticks and an edit-list skip of 2940, reproducing the excess
  // 1916 / 44100 s. The normal fixtures use FFmpeg's native encoder delay.
  const timings = extended ? ['-bsf:a',
    String.raw`setts=ts=if(eq(N\,0)\,-2940\,PTS):duration=if(eq(N\,0)\,2940\,DURATION)`] : []
  ffmpeg('-y', '-f', 'lavfi', '-i', 'color=c=' + color + ':d=' + length + ':s=1280x720:r=30',
    '-f', 'lavfi', '-i', 'anoisesrc=r=' + hz + ':seed=' + (index + 1) + ':a=0.4:d=' + duration,
    '-af', 'lowpass=f=1700', '-ac', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', ...timings, '-movie_timescale', String(hz), file)
  const { packets, streams: [audio] } = probe(file, '-select_streams', 'a', '-read_intervals', '%+#3',
    '-show_entries', 'stream=sample_rate,duration_ts,channels:packet=pts,duration:packet_side_data=skip_samples')
  const skip = extended ? 2940 : 1024
  assert.deepEqual([audio.sample_rate, audio.channels, audio.duration_ts], [String(hz), 2, Math.round(hz * duration)])
  assert.deepEqual(packets.map(p => [p.pts, p.duration]), [[-skip, skip], [0, 1024], [1024, 1024]])
  assert.equal(packets[0].side_data_list[0].skip_samples, skip)
  return { file, length, duration, hz }
}

async function render({ page, editor, tools, dir, read, execute }, name, settings) {
  const inputs = settings.map((spec, i) => sample(dir, name, i, ...spec))
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), tools.getByRole('button', { name: '导入素材' }).click(),
  ])
  await chooser.setFiles(inputs.map(input => input.file))
  const idle = () => editor.locator('.dsh-tools[aria-busy="false"]').waitFor({ timeout: 60000 })
  await idle()
  await tools.getByText('未保存').waitFor()
  await tools.getByRole('button', { name: '保存草稿' }).click()
  await tools.getByText(/已保存/).waitFor()
  for (const input of inputs) {
    const draft = await read()
    assert.equal(draft.media.length, inputs.length)
    const media = draft.media.find(item => item.name === basename(input.file))
    assert.ok(Math.abs(media.duration - input.duration) < 0.002, JSON.stringify(media))
    await execute({ action: 'insert', mediaId: media.id, expectedRevision: draft.revision })
  }
  const timeline = await read()
  const clips = timeline.tracks.flatMap(t => t.clips).sort((a, b) => a.startTime - b.startTime)
  assert.equal(clips.length, inputs.length)
  for (const [i, clip] of clips.entries()) {
    assert.equal(timeline.media.find(item => item.id === clip.mediaId).name, basename(inputs[i].file))
    assert.ok(Math.abs(clip.duration - inputs[i].duration) < 0.002)
    assert.equal(clip.startTime, i === 0 ? 0 : clips[i - 1].startTime + clips[i - 1].duration)
  }
  async function capture(name, start) {
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), start()])
    const path = join(dir, name)
    await download.saveAs(path)
    await idle()
    assert.deepEqual(await read(), timeline)
    return path
  }
  await editor.getByRole('button', { name: '导出选项' }).click()
  await editor.getByText('自定义导出…').click()
  await editor.getByText('匹配源素材').waitFor()
  const movie = await capture(name + '-matched.mp4', () => editor.getByRole('button', { name: '快速导出' }).click())
  const wav = await capture(name + '-mix.wav', () => execute({
    action: 'export', operation: 'start', preset: 'wav', expectedRevision: timeline.revision,
  }))
  const { streams } = probe(movie, '-show_streams')
  const video = streams.find(s => s.codec_type === 'video')
  const audio = streams.find(s => s.codec_type === 'audio')
  const mix = decode(wav), mp4 = decode(movie)
  const sources = inputs.map(input => decode(input.file))
  const measurements = inputs.flatMap(({ length, hz }, i) => {
    const source = sources[i]
    const start = clips[i].startTime
    return [0.2, length - 0.7].map(at => ({
      clip: i + 1, start, at, hz, wav: measure(source, mix, start, at), mp4: measure(source, mp4, start, at),
    }))
  })
  assert.deepEqual([video.codec_name, video.width, video.height, video.r_frame_rate], ['h264', 1280, 720, '30/1'])
  assert.deepEqual([audio.codec_name, audio.sample_rate, audio.channels], ['aac', '48000', 2])
  assert.equal(Number(video.start_time), 0)
  assert.equal(Number(audio.start_time), 0)
  const duration = timeline.duration
  const videoFrames = Math.ceil(duration * 30)
  assert.equal(Number(video.nb_frames), videoFrames)
  assert.ok(Math.abs(Number(audio.duration) - duration) < 0.00005)
  for (const pcm of [mix, mp4]) assert.ok(Math.abs(pcm.length - Math.round(duration * rate)) <= 1)
  // Decode every frame and verify the color cut happens on the exact frame
  // implied by each fractional start, rather than only counting packets.
  const rgb = ffmpeg('-i', movie, '-an', '-vf', 'scale=2:2', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-')
  assert.equal(rgb.length, videoFrames * 12)
  for (let n = 0; n < videoFrames; n++) {
    const expected = clips.findLastIndex(clip => clip.startTime <= n / 30)
    const pixel = [...rgb.subarray(n * 12, n * 12 + 3)]
    assert.ok(pixel[expected] > 90 && pixel[expected] === Math.max(...pixel), 'Incorrect image at frame ' + n)
  }
  const tails = inputs.map(({ duration, hz }, i) => {
    const source = sources[i]
    const start = clips[i].startTime
    const end = duration - (name === 'extended' ? 1916 / hz : 0)
    function tail(pcm) {
      // The corrected track should keep the last audible portion and
      // leave the remaining timeline space quiet before the next cut.
      const match = measure(source, pcm, start, end - 0.035, 0.02, rate / 100)
      if (name === 'extended') {
        const cut = Math.round((start + duration) * rate)
        const gap = pcm.subarray(cut - 0.030 * rate, cut - 0.010 * rate)
        match.gapRms = Math.sqrt(gap.reduce((sum, v) => sum + v * v, 0) / gap.length)
      }
      return match
    }
    return { clip: i + 1, wav: tail(mix), mp4: tail(mp4) }
  })
  console.log(name, 'WAV / MP4 delays (ms)', measurements.map(m => [m.wav.delayMs, m.mp4.delayMs]))
  return { name, duration, videoFrames, audioSeconds: Number(audio.duration), measurements, tails }
}

await runAcceptance('audio-sync', async fixture => {
  const { dir, page, open, scope } = fixture
  const path = join(dir, 'results.json')
  const client = readFileSync(join(process.env.OPENREEL_PACKAGE || 'dist', 'client.js'))
  const result = { client: createHash('sha256').update(client).digest('hex'), cases: [], passed: false }
  const save = () => writeFileSync(path, JSON.stringify(result, null, 2) + '\n')
  save()
  result.cases.push(await render(fixture, 'extended', [
    [10, 10.054, 44100], [15, 15.07, 44100], [15, 15.07, 44100],
  ]))
  save()
  const control = await open({ ...scope, sessionId: 'audio-sync-normal' })
  result.cases.push(await render({ page, dir, ...control }, 'normal', [[2, 2, 44100], [3, 3, 48000]]))
  save()
  for (const item of result.cases) {
    for (const row of [...item.measurements, ...item.tails]) {
      for (const stream of [row.wav, row.mp4]) {
        assert.ok(Math.abs(stream.delayMs) <= 1, JSON.stringify(row))
        assert.ok(stream.correlation > 0.9 && Math.abs(stream.gainDb) < 1, JSON.stringify(row))
        if ('gapRms' in stream) assert.ok(stream.gapRms < 0.003, JSON.stringify(row))
      }
    }
  }
  result.passed = true
  save()
})
