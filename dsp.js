const { spawn } = require('child_process');
const fs = require('fs');

/**
 * Extract audio from a media file using FFmpeg, returning a Float32Array of mono PCM samples.
 * Resamples to `sampleRate` Hz.
 */
function extractAudio(filePath, sampleRate = 8000) {
    return new Promise((resolve, reject) => {
        // Spawn FFmpeg to extract audio as 16-bit little-endian PCM, mono, resampled
        const ffmpeg = spawn('ffmpeg', [
            '-loglevel', 'error',
            '-i', filePath,
            '-f', 's16le',
            '-ac', '1',
            '-ar', sampleRate.toString(),
            '-'
        ]);

        const chunks = [];
        ffmpeg.stdout.on('data', (chunk) => {
            chunks.push(chunk);
        });

        let stderr = '';
        ffmpeg.stderr.on('data', (data) => {
            stderr += data.toString();
        });

        ffmpeg.on('close', (code) => {
            if (code !== 0) {
                reject(new Error(`ffmpeg exited with code ${code}. Stderr: ${stderr.trim()}`));
                return;
            }
            const buffer = Buffer.concat(chunks);
            const numSamples = Math.floor(buffer.length / 2);
            const pcm = new Float32Array(numSamples);
            for (let i = 0; i < numSamples; i++) {
                pcm[i] = buffer.readInt16LE(i * 2) / 32768.0;
            }
            resolve(pcm);
        });
    });
}

/**
 * Simple WAV parser for 16-bit PCM WAV templates.
 */
function parseWav(buffer) {
    const riff = buffer.toString('ascii', 0, 4);
    if (riff !== 'RIFF') throw new Error('Not a RIFF file');
    const format = buffer.toString('ascii', 8, 12);
    if (format !== 'WAVE') throw new Error('Not a WAVE file');
    
    let offset = 12;
    let sampleRate = 0;
    let numChannels = 0;
    let bitsPerSample = 0;
    let dataOffset = 0;
    let dataSize = 0;
    
    while (offset < buffer.length) {
        const chunkId = buffer.toString('ascii', offset, offset + 4);
        const chunkSize = buffer.readUInt32LE(offset + 4);
        if (chunkId === 'fmt ') {
            numChannels = buffer.readUInt16LE(offset + 8 + 2);
            sampleRate = buffer.readUInt32LE(offset + 8 + 4);
            bitsPerSample = buffer.readUInt16LE(offset + 8 + 14);
        } else if (chunkId === 'data') {
            dataOffset = offset + 8;
            dataSize = chunkSize;
            break;
        }
        offset += 8 + chunkSize;
    }
    
    if (!sampleRate) throw new Error('Could not find fmt chunk');
    if (!dataOffset) throw new Error('Could not find data chunk');
    if (bitsPerSample !== 16) throw new Error(`Only 16-bit PCM is supported, got ${bitsPerSample} bits`);
    
    const numSamples = Math.floor(dataSize / 2);
    const pcm = new Float32Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
        pcm[i] = buffer.readInt16LE(dataOffset + i * 2) / 32768.0;
    }
    
    return { sampleRate, numChannels, pcm };
}

/**
 * Resample a Float32Array PCM buffer.
 */
function resample(pcm, fromRate, toRate) {
    if (fromRate === toRate) return pcm;
    const ratio = fromRate / toRate;
    const newLength = Math.round(pcm.length / ratio);
    const result = new Float32Array(newLength);
    for (let i = 0; i < newLength; i++) {
        const srcIdx = i * ratio;
        const idxBelow = Math.floor(srcIdx);
        const idxAbove = Math.min(pcm.length - 1, idxBelow + 1);
        const weight = srcIdx - idxBelow;
        result[i] = (1 - weight) * pcm[idxBelow] + weight * pcm[idxAbove];
    }
    return result;
}

/**
 * Average stereo channels to mono.
 */
function makeMono(pcm, numChannels) {
    if (numChannels === 1) return pcm;
    const len = Math.floor(pcm.length / numChannels);
    const mono = new Float32Array(len);
    for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let c = 0; c < numChannels; c++) {
            sum += pcm[i * numChannels + c];
        }
        mono[i] = sum / numChannels;
    }
    return mono;
}

// Helper for bit-reversal
function bitReverse(n, bits) {
    let reversed = 0;
    for (let i = 0; i < bits; i++) {
        if ((n & (1 << i)) !== 0) {
            reversed |= (1 << (bits - 1 - i));
        }
    }
    return reversed;
}

/**
 * High-performance precomputed iterative FFT.
 */
class FFT {
    constructor(size) {
        this.size = size;
        this.bits = Math.log2(size);
        this.revTable = new Uint32Array(size);
        for (let i = 0; i < size; i++) {
            this.revTable[i] = bitReverse(i, this.bits);
        }
        this.cosTable = new Float32Array(size / 2);
        this.sinTable = new Float32Array(size / 2);
        for (let k = 0; k < size / 2; k++) {
            const theta = -2 * Math.PI * k / size;
            this.cosTable[k] = Math.cos(theta);
            this.sinTable[k] = Math.sin(theta);
        }
    }

    forward(re, im) {
        const n = this.size;
        for (let i = 0; i < n; i++) {
            const j = this.revTable[i];
            if (i < j) {
                let temp = re[i]; re[i] = re[j]; re[j] = temp;
                temp = im[i]; im[i] = im[j]; im[j] = temp;
            }
        }
        for (let len = 2; len <= n; len <<= 1) {
            const halfLen = len >> 1;
            const tabStep = n / len;
            for (let i = 0; i < n; i += len) {
                for (let j = 0; j < halfLen; j++) {
                    const k = i + j;
                    const l = k + halfLen;
                    const tCos = this.cosTable[j * tabStep];
                    const tSin = this.sinTable[j * tabStep];
                    const tRe = re[l] * tCos - im[l] * tSin;
                    const tIm = re[l] * tSin + im[l] * tCos;
                    re[l] = re[k] - tRe;
                    im[l] = im[k] - tIm;
                    re[k] += tRe;
                    im[k] += tIm;
                }
            }
        }
    }
}

/**
 * Generate a spectrogram using Short-Time Fourier Transform (STFT).
 */
function computeSpectrogram(pcm, sampleRate = 8000, fftSize = 512, hopSize = 128) {
    const fft = new FFT(fftSize);
    const numFrames = Math.floor((pcm.length - fftSize) / hopSize) + 1;
    const spectrogram = [];
    
    // Precompute Hann Window
    const window = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
        window[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / (fftSize - 1)));
    }
    
    for (let f = 0; f < numFrames; f++) {
        const start = f * hopSize;
        const re = new Float32Array(fftSize);
        const im = new Float32Array(fftSize);
        
        for (let i = 0; i < fftSize; i++) {
            re[i] = pcm[start + i] * window[i];
        }
        
        fft.forward(re, im);
        
        // Magnitude spectrum (first half, positive frequencies)
        const frameMagnitude = new Float32Array(fftSize / 2);
        for (let i = 0; i < fftSize / 2; i++) {
            frameMagnitude[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
        }
        spectrogram.push(frameMagnitude);
    }
    
    return spectrogram;
}

/**
 * Slide the template across search spectrogram and compute 2D NCC peaks.
 * Uses a frequency band restriction corresponding to human scream ranges.
 */
function searchTemplate(searchSpec, templateSpec, hopSize, sampleRate, threshold = 0.65) {
    const M = searchSpec[0].length; // number of frequency bins (e.g. 256)
    const L = searchSpec.length;    // search spectrogram length in frames
    const N = templateSpec.length;  // template length in frames
    
    if (L < N) return [];
    
    // Restrict frequency bins to human vocal scream range: 150 Hz to 3500 Hz
    // binIndex = freq * fftSize / sampleRate
    // For sampleRate = 8000, fftSize = 512: binIndex = freq / 15.625
    // 150Hz -> bin 10, 3500Hz -> bin 224
    const binStart = 10;
    const binEnd = 224;
    const numBins = binEnd - binStart;
    const totalSize = N * numBins;
    
    // Precompute template statistics
    let tempSum = 0;
    let tempSqSum = 0;
    for (let j = 0; j < N; j++) {
        const frame = templateSpec[j];
        for (let i = binStart; i < binEnd; i++) {
            const val = frame[i];
            tempSum += val;
            tempSqSum += val * val;
        }
    }
    
    const tempMean = tempSum / totalSize;
    const tempVar = tempSqSum - tempSum * tempSum / totalSize;
    const tempStd = Math.sqrt(Math.max(0, tempVar));
    
    const detections = [];
    
    // We preallocate some buffers to optimize execution speed
    for (let t = 0; t <= L - N; t++) {
        let searchSum = 0;
        let searchSqSum = 0;
        let dotProduct = 0;
        
        for (let j = 0; j < N; j++) {
            const searchFrame = searchSpec[t + j];
            const tempFrame = templateSpec[j];
            for (let i = binStart; i < binEnd; i++) {
                const sVal = searchFrame[i];
                const tVal = tempFrame[i];
                searchSum += sVal;
                searchSqSum += sVal * sVal;
                dotProduct += sVal * tVal;
            }
        }
        
        const searchMean = searchSum / totalSize;
        const searchVar = searchSqSum - searchSum * searchSum / totalSize;
        const searchStd = Math.sqrt(Math.max(0, searchVar));
        
        let correlation = 0;
        if (tempStd > 0 && searchStd > 0) {
            const covariance = dotProduct - (searchSum * tempSum / totalSize);
            correlation = covariance / (tempStd * searchStd);
        }
        
        const timeSec = (t * hopSize) / sampleRate;
        detections.push({ time: timeSec, val: correlation });
    }
    
    // Find local peaks in the correlation timeline above the threshold
    const peaks = [];
    let best = { time: 0, val: -Infinity };
    for (let i = 1; i < detections.length - 1; i++) {
        const prev = detections[i - 1].val;
        const curr = detections[i].val;
        const next = detections[i + 1].val;

        // Track the single best local maximum regardless of threshold
        if (curr > prev && curr > next && curr > best.val) {
            best = { time: detections[i].time, val: curr };
        }

        if (curr > threshold && curr > prev && curr > next) {
            peaks.push({ time: detections[i].time, val: curr });
        }
    }

    return { peaks, best };
}

/**
 * Filter overlapping detections keeping the highest-confidence ones.
 */
function nonMaxSuppression(detections, windowSizeSec = 1.5) {
    detections.sort((a, b) => b.val - a.val);
    const accepted = [];
    for (const det of detections) {
        let overlap = false;
        for (const acc of accepted) {
            if (Math.abs(det.time - acc.time) < windowSizeSec) {
                overlap = true;
                break;
            }
        }
        if (!overlap) {
            accepted.push(det);
        }
    }
    accepted.sort((a, b) => a.time - b.time);
    return accepted;
}

/**
 * Extract a video/audio clip from `inputFile` starting at `start` seconds with duration `duration` seconds, saving it to `outputPath`.
 */
function extractClip(inputFile, start, duration, outputPath) {
    return new Promise((resolve, reject) => {
        const ffmpeg = spawn('ffmpeg', [
            '-y',
            '-loglevel', 'error',
            '-ss', start.toFixed(3),
            '-i', inputFile,
            '-t', duration.toFixed(3),
            '-c', 'copy',
            outputPath
        ]);

        let stderr = '';
        ffmpeg.stderr.on('data', (data) => {
            stderr += data.toString();
        });

        ffmpeg.on('close', (code) => {
            if (code !== 0) {
                // Fallback to re-encoding if stream copy fails
                const reencodeFfmpeg = spawn('ffmpeg', [
                    '-y',
                    '-loglevel', 'error',
                    '-ss', start.toFixed(3),
                    '-i', inputFile,
                    '-t', duration.toFixed(3),
                    outputPath
                ]);

                let reStderr = '';
                reencodeFfmpeg.stderr.on('data', (data) => {
                    reStderr += data.toString();
                });

                reencodeFfmpeg.on('close', (reCode) => {
                    if (reCode !== 0) {
                        reject(new Error(`FFmpeg clip extraction failed. Stream copy error: ${stderr.trim()}. Re-encode error: ${reStderr.trim()}`));
                    } else {
                        resolve();
                    }
                });
            } else {
                resolve();
            }
        });
    });
}

module.exports = {
    extractAudio,
    parseWav,
    resample,
    makeMono,
    computeSpectrogram,
    searchTemplate,
    nonMaxSuppression,
    extractClip
};

