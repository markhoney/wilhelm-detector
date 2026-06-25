const fs = require('fs');
const path = require('path');
const dsp = require('./dsp.js');

// This script generates a test wav file containing:
// - 3 seconds of background noise
// - Wilhelm Take 4 inserted at 3.0s
// - 3 seconds of background noise
// - Wilhelm Take 5 inserted at 8.0s
// - 3 seconds of background noise
// Total length: ~14.5 seconds

function writeWav(destPath, pcm, sampleRate) {
    const dataSize = pcm.length * 2;
    const buffer = Buffer.alloc(44 + dataSize);
    
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + dataSize, 4);
    buffer.write('WAVE', 8);
    buffer.write('fmt ', 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);  // PCM
    buffer.writeUInt16LE(1, 22);  // Mono
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(dataSize, 40);
    
    for (let i = 0; i < pcm.length; i++) {
        const sample = Math.max(-1, Math.min(1, pcm[i]));
        const val = sample < 0 ? sample * 32768 : sample * 32767;
        buffer.writeInt16LE(Math.round(val), 44 + i * 2);
    }
    
    fs.writeFileSync(destPath, buffer);
}

function main() {
    const templatesDir = path.join(__dirname, 'templates');
    const w4Path = path.join(templatesDir, 'Wilhelm_4.wav');
    const w5Path = path.join(templatesDir, 'Wilhelm_5.wav');
    
    if (!fs.existsSync(w4Path) || !fs.existsSync(w5Path)) {
        console.error("Templates not found. Run index.js first to download them!");
        process.exit(1);
    }
    
    console.log("Loading templates for generating test file...");
    const wav4 = dsp.parseWav(fs.readFileSync(w4Path));
    const wav5 = dsp.parseWav(fs.readFileSync(w5Path));
    
    // We downsample/resample templates to 44100 Hz if they aren't, or keep their original rate.
    // The test wav will be generated at 44100 Hz.
    const rate = 44100;
    const pcm4 = dsp.resample(dsp.makeMono(wav4.pcm, wav4.numChannels), wav4.sampleRate, rate);
    const pcm5 = dsp.resample(dsp.makeMono(wav5.pcm, wav5.numChannels), wav5.sampleRate, rate);
    
    const noiseLength = rate * 3.0; // 3 seconds
    const totalLength = noiseLength + pcm4.length + noiseLength + pcm5.length + noiseLength;
    const testPcm = new Float32Array(totalLength);
    
    // 1. Add low background noise
    for (let i = 0; i < testPcm.length; i++) {
        testPcm[i] = (Math.random() - 0.5) * 0.02; // soft white noise
    }
    
    // 2. Insert Take 4 at 3.0 seconds
    const insertIdx4 = Math.round(rate * 3.0);
    console.log(`Inserting Take 4 at sample ${insertIdx4} (3.00s), length: ${pcm4.length} samples`);
    for (let i = 0; i < pcm4.length; i++) {
        testPcm[insertIdx4 + i] += pcm4[i];
    }
    
    // 3. Insert Take 5 at (3.0s + Take 4 duration + 3.0s)
    const insertIdx5 = insertIdx4 + pcm4.length + Math.round(rate * 3.0);
    const insertTime5 = insertIdx5 / rate;
    console.log(`Inserting Take 5 at sample ${insertIdx5} (${insertTime5.toFixed(2)}s), length: ${pcm5.length} samples`);
    for (let i = 0; i < pcm5.length; i++) {
        testPcm[insertIdx5 + i] += pcm5[i];
    }
    
    const outputPath = path.join(__dirname, 'test_input.wav');
    console.log(`Writing test file: ${outputPath}...`);
    writeWav(outputPath, testPcm, rate);
    console.log("Test file generation complete!");
}

main();
