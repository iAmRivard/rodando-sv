import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const SAMPLE_RATE = 22_050;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const outputDirectory = resolve(process.cwd(), 'public/audio');

function clampSample(value) {
  return Math.max(-1, Math.min(1, value));
}

function envelope(time, duration, attack, release) {
  const attackGain = Math.min(1, time / attack);
  const releaseGain = Math.min(1, Math.max(0, (duration - time) / release));
  return Math.sin((Math.min(attackGain, releaseGain) * Math.PI) / 2);
}

function render(durationSeconds, sampleAt) {
  const sampleCount = Math.ceil(durationSeconds * SAMPLE_RATE);
  const samples = new Int16Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const time = index / SAMPLE_RATE;
    samples[index] = Math.round(clampSample(sampleAt(time, durationSeconds)) * 32_767);
  }
  return samples;
}

function wavBuffer(samples) {
  const bytesPerSample = BITS_PER_SAMPLE / 8;
  const dataSize = samples.length * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(CHANNELS, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * CHANNELS * bytesPerSample, 28);
  buffer.writeUInt16LE(CHANNELS * bytesPerSample, 32);
  buffer.writeUInt16LE(BITS_PER_SAMPLE, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  for (let index = 0; index < samples.length; index += 1) {
    buffer.writeInt16LE(samples[index], 44 + index * bytesPerSample);
  }
  return buffer;
}

function hornSample(time, duration) {
  const vibrato = Math.sin(2 * Math.PI * 5.2 * time) * 1.8;
  const low = Math.sin(2 * Math.PI * (356 + vibrato) * time);
  const high = Math.sin(2 * Math.PI * (448 + vibrato * 1.15) * time + 0.22);
  const body = Math.tanh((low * 0.58 + high * 0.42) * 1.45);
  return body * envelope(time, duration, 0.012, 0.11) * 0.58;
}

function checkpointSample(time, duration) {
  const ping = (start, frequency) => {
    const local = time - start;
    if (local < 0 || local > 0.17) return 0;
    const decay = Math.exp(-local * 16);
    const attack = Math.min(1, local / 0.004);
    return (
      Math.sin(2 * Math.PI * frequency * local) * 0.72 +
      Math.sin(2 * Math.PI * frequency * 2.01 * local) * 0.2 +
      Math.sin(2 * Math.PI * frequency * 3.97 * local) * 0.08
    ) * decay * attack;
  };
  const tail = Math.min(1, Math.max(0, (duration - time) / 0.035));
  return (ping(0, 784) + ping(0.105, 1_176)) * tail * 0.66;
}

await mkdir(outputDirectory, { recursive: true });
const outputs = [
  ['horn.wav', render(0.44, hornSample)],
  ['checkpoint.wav', render(0.31, checkpointSample)],
];

for (const [name, samples] of outputs) {
  const destination = resolve(outputDirectory, name);
  await writeFile(destination, wavBuffer(samples));
  process.stdout.write(`Generated ${name}: ${samples.length} mono PCM samples at ${SAMPLE_RATE} Hz.\n`);
}
