#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const https = require('https');
const { globSync } = require('fs');
const dsp = require('./dsp.js');

// Constants
const ARCHIVE_BASE_URL = 'https://archive.org/download/Wilhelm-ScreamSFX/';
const SAMPLE_RATE = 8000;
const FFT_SIZE = 512;
const HOP_SIZE = 128;

function printHelp() {
    console.log(`
Wilhelm Scream CLI Detector
Batch-process video and audio files to detect the iconic Wilhelm Scream.

Usage:
  wilhelm-detect [options] <files...>
  node index.js [options] <files...>

Options:
  -i, --input <pattern>     Input file path or glob pattern (e.g. "*.mp4"). Can be specified multiple times.
  -t, --threshold <percent> Detection confidence threshold as a percentage 0-100 (default: 65).
  --take <number>           Which Wilhelm Scream take to use for matching, 1-6 (default: 4).
  -f, --format <format>     Output format: "text", "json", or "csv" (default: "text").
  -d, --templates <path>    Directory where templates are cached (default: ./templates inside package).
  -s, --split               Extract video/audio snippets for each detection.
  --split-before <sec>      Buffer seconds before the detection to include in clip (default: 3).
  --split-after <sec>       Buffer seconds after the detection to include in clip (default: 3).
  --split-dir <path>        Directory where clips are saved (default: ./clips in working dir).
  -h, --help                Show this help message.

Examples:
  node index.js -i "movies/*.mp4"
  node index.js scene1.mp4 scene2.mp4 --threshold 75 --format json
  node index.js -i movie.mkv --take 5 --split --split-dir ./reviews
`);
}

// Redirect-following downloader
function downloadFile(url, dest) {
    return new Promise((resolve, reject) => {
        const file = fs.createWriteStream(dest);
        const request = https.get(url, (response) => {
            const status = response.statusCode;
            if (status === 301 || status === 302 || status === 307 || status === 308) {
                file.close();
                fs.unlink(dest, () => {});
                const newUrl = response.headers.location;
                downloadFile(newUrl, dest).then(resolve).catch(reject);
                return;
            }
            if (status !== 200) {
                file.close();
                fs.unlink(dest, () => {});
                reject(new Error(`Failed to download: ${status}`));
                return;
            }
            response.pipe(file);
            file.on('finish', () => {
                file.close();
                resolve();
            });
        });
        request.on('error', (err) => {
            file.close();
            fs.unlink(dest, () => {});
            reject(err);
        });
    });
}

// Helper to format timestamps
function formatTimestamp(seconds) {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 1000);
    const pad = (num, size) => num.toString().padStart(size, '0');
    return `${pad(hrs, 2)}:${pad(mins, 2)}:${pad(secs, 2)}.${pad(ms, 3)}`;
}

// Check and download missing templates from Archive.org
async function ensureTemplates(templatesDir) {
    if (!fs.existsSync(templatesDir)) {
        fs.mkdirSync(templatesDir, { recursive: true });
    }
    
    const missing = [];
    for (let t = 1; t <= 6; t++) {
        const filename = `Wilhelm_${t}.wav`;
        const filePath = path.join(templatesDir, filename);
        if (!fs.existsSync(filePath)) {
            missing.push(t);
        }
    }
    
    if (missing.length > 0) {
        console.error(`Missing ${missing.length} reference template(s) in: ${templatesDir}`);
        console.error('Downloading original screams from Archive.org...');
        
        for (const t of missing) {
            const filename = `Wilhelm_${t}.wav`;
            const destPath = path.join(templatesDir, filename);
            const downloadUrl = `${ARCHIVE_BASE_URL}Wilhelm%20${t}.wav`;
            
            process.stderr.write(` -> Downloading Take ${t}/6... `);
            try {
                await downloadFile(downloadUrl, destPath);
                console.error('Done!');
            } catch (err) {
                console.error('Failed!');
                throw new Error(`Failed to download Take ${t}: ${err.message}`);
            }
        }
        console.error('All reference templates ready!\n');
    }
}

// Load and pre-process a single template take
function loadTemplates(templatesDir, takeNumber) {
    const filename = `Wilhelm_${takeNumber}.wav`;
    const filePath = path.join(templatesDir, filename);
    const buffer = fs.readFileSync(filePath);
    const wav = dsp.parseWav(buffer);
    const mono = dsp.makeMono(wav.pcm, wav.numChannels);
    const resampled = dsp.resample(mono, wav.sampleRate, SAMPLE_RATE);
    const spec = dsp.computeSpectrogram(resampled, SAMPLE_RATE, FFT_SIZE, HOP_SIZE);
    return [{ name: `Take ${takeNumber}`, spectrogram: spec }];
}

// Main execution block
async function main() {
    const args = process.argv.slice(2);
    let inputPatterns = [];
    let threshold = 0.65;  // stored internally as 0-1
    let takeNumber = 4;    // default to the classic Take 4
    let format = 'text';
    let templatesDir = path.join(__dirname, 'templates');
    let split = false;
    let splitBefore = 3;
    let splitAfter = 3;
    let splitDir = path.join(process.cwd(), 'clips');
    
    // Parse arguments
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === '-h' || arg === '--help') {
            printHelp();
            process.exit(0);
        } else if (arg === '-i' || arg === '--input') {
            inputPatterns.push(args[++i]);
        } else if (arg === '-t' || arg === '--threshold') {
            const pct = parseFloat(args[++i]);
            if (isNaN(pct) || pct < 0 || pct > 100) {
                console.error('Error: Threshold must be a percentage between 0 and 100.');
                process.exit(1);
            }
            threshold = pct / 100;
        } else if (arg === '--take') {
            takeNumber = parseInt(args[++i], 10);
            if (isNaN(takeNumber) || takeNumber < 1 || takeNumber > 6) {
                console.error('Error: --take must be a number between 1 and 6.');
                process.exit(1);
            }
        } else if (arg === '-f' || arg === '--format') {
            format = args[++i].toLowerCase();
            if (format !== 'text' && format !== 'json' && format !== 'csv') {
                console.error('Error: Format must be "text", "json", or "csv".');
                process.exit(1);
            }
        } else if (arg === '-d' || arg === '--templates') {
            templatesDir = args[++i];
        } else if (arg === '-s' || arg === '--split') {
            split = true;
        } else if (arg === '--split-before') {
            splitBefore = parseFloat(args[++i]);
        } else if (arg === '--split-after') {
            splitAfter = parseFloat(args[++i]);
        } else if (arg === '--split-dir') {
            splitDir = args[++i];
        } else if (!arg.startsWith('-')) {
            inputPatterns.push(arg);
        }
    }
    
    if (inputPatterns.length === 0) {
        console.error('Error: No input files specified.');
        printHelp();
        process.exit(1);
    }
    
    // Check templates
    try {
        await ensureTemplates(templatesDir);
    } catch (err) {
        console.error(`Error: Failed to setup reference templates: ${err.message}`);
        process.exit(1);
    }
    
    // Load templates
    let templates;
    try {
        templates = loadTemplates(templatesDir, takeNumber);
        console.error(`Using Wilhelm Scream Take ${takeNumber} as reference (threshold: ${(threshold * 100).toFixed(0)}%).`);
    } catch (err) {
        console.error(`Error: Failed to load template audio: ${err.message}`);
        process.exit(1);
    }
    
    // Expand globs to file list
    let files = [];
    for (const pattern of inputPatterns) {
        try {
            const matched = globSync(pattern);
            files.push(...matched);
        } catch (e) {
            if (fs.existsSync(pattern)) {
                files.push(pattern);
            }
        }
    }
    files = [...new Set(files)]; // Deduplicate
    
    if (files.length === 0) {
        console.error('Error: No matching files found.');
        process.exit(1);
    }
    
    console.error(`Found ${files.length} file(s) to process.`);
    
    const allDetections = [];
    
    if (format === 'csv') {
        console.log('File,TimeSeconds,Timestamp,Take,Confidence');
    }
    
    for (let f = 0; f < files.length; f++) {
        const file = files[f];
        const fileBase = path.basename(file);
        
        console.error(`[${f + 1}/${files.length}] Processing: ${fileBase}...`);
        
        try {
            // 1. Extract audio
            const pcm = await dsp.extractAudio(file, SAMPLE_RATE);
            
            // 2. Compute search spectrogram
            const searchSpec = dsp.computeSpectrogram(pcm, SAMPLE_RATE, FFT_SIZE, HOP_SIZE);
            
            // 3. Search against each template
            const fileDetections = [];
            let closestMiss = { time: 0, val: -Infinity, take: null };
            for (const template of templates) {
                const { peaks, best } = dsp.searchTemplate(searchSpec, template.spectrogram, HOP_SIZE, SAMPLE_RATE, threshold);
                for (const peak of peaks) {
                    fileDetections.push({
                        file,
                        time: peak.time,
                        timestamp: formatTimestamp(peak.time),
                        take: template.name,
                        confidence: peak.val
                    });
                }
                // Track the overall best correlation across all templates
                if (best.val > closestMiss.val) {
                    closestMiss = { time: best.time, val: best.val, take: template.name };
                }
            }
            
            // 4. Group overlaps (NMS)
            const cleanDetections = dsp.nonMaxSuppression(fileDetections, 1.5);
            allDetections.push(...cleanDetections);
            
            // 4.5 Extract review snippets if requested
            if (split && cleanDetections.length > 0) {
                if (!fs.existsSync(splitDir)) {
                    fs.mkdirSync(splitDir, { recursive: true });
                }
                const ext = path.extname(file);
                const base = path.basename(file, ext);
                
                for (let idx = 0; idx < cleanDetections.length; idx++) {
                    const det = cleanDetections[idx];
                    const start = Math.max(0, det.time - splitBefore);
                    const duration = (det.time - start) + splitAfter;
                    
                    const timeStr = det.time.toFixed(1) + 's';
                    const takeStr = det.take.toLowerCase().replace(' ', '_');
                    const outName = `${base}_scream_${idx + 1}_${takeStr}_${timeStr}${ext}`;
                    const outPath = path.join(splitDir, outName);
                    
                    console.error(`   -> Extracting clip ${idx + 1}/${cleanDetections.length}: ${outName}...`);
                    try {
                        await dsp.extractClip(file, start, duration, outPath);
                    } catch (clipErr) {
                        console.error(`   -> Failed to extract clip ${outName}: ${clipErr.message}`);
                    }
                }
            }
            
            // 5. Output file results immediately if text format
            if (format === 'text') {
                console.log(`File: ${file}`);
                if (cleanDetections.length === 0) {
                    console.log('  No Wilhelm Screams detected.');
                    // Print the closest miss so the user can tune the threshold
                    if (closestMiss.take !== null && closestMiss.val > -Infinity) {
                        const missTimestamp = formatTimestamp(closestMiss.time);
                        const missScore = (closestMiss.val * 100).toFixed(1);
                        console.log(`  Closest miss: ${missTimestamp}  score ${missScore}%  (${closestMiss.take})`);
                        console.log(`  (Set --threshold below ${closestMiss.val.toFixed(3)} to include this hit)`);
                    }
                } else {
                    for (const det of cleanDetections) {
                        console.log(`  - ${det.timestamp}: ${det.take} (${(det.confidence * 100).toFixed(1)}% Match)`);
                    }
                    console.log(`  (Found ${cleanDetections.length} matches)`);
                }
                console.log('');
            } else if (format === 'csv') {
                for (const det of cleanDetections) {
                    console.log(`"${det.file}",${det.time.toFixed(3)},"${det.timestamp}","${det.take}",${det.confidence.toFixed(4)}`);
                }
            }
        } catch (err) {
            console.error(`Error processing file ${file}: ${err.message}`);
            // If text format, print error line so output has some record
            if (format === 'text') {
                console.log(`File: ${file} (Error: ${err.message})\n`);
            }
        }
    }
    
    // Output JSON at the end if selected
    if (format === 'json') {
        console.log(JSON.stringify(allDetections, null, 2));
    }
    
    console.error('Processing complete!');
}

main().catch(err => {
    console.error(`Fatal error: ${err.message}`);
    process.exit(1);
});
