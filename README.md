# Wilhelm Scream CLI Detector

A high-performance, batch-scriptable Node.js command-line interface (CLI) tool that scans video and audio files to detect the presence of the iconic **Wilhelm Scream**.

It processes audio streams directly in memory using `ffmpeg`, generates high-resolution spectrograms using a custom Cooley-Tukey FFT, and runs 2D Normalized Cross-Correlation (NCC) against the 6 original takes of the scream.

## Prerequisites

1. **Node.js** (v22.0.0 or higher is recommended, as it uses the built-in glob engine).
2. **FFmpeg** installed and added to your system's PATH.
   - This tool spawns `ffmpeg` as a child process to demux, decode, and resample audio tracks.

## Installation

1. Clone or copy the project files to a local directory:
   `C:\Users\mark\.gemini\antigravity\scratch\wilhelm-detector`
2. Navigate into the directory:
   `cd wilhelm-detector`
3. (Optional) Link the bin to make it globally executable on your system:
   `npm link`
   Now you can use the command `wilhelm-detect` anywhere on your machine!

## CLI Usage

```bash
node index.js [options] <files...>
```

If you ran `npm link`, you can run:
```bash
wilhelm-detect [options] <files...>
```

### Options

*   `-i, --input <pattern>`: Specify a file path or glob pattern (e.g. `"movies/*.mp4"`). Can be specified multiple times. You can also specify files directly as trailing arguments.
*   `-t, --threshold <value>`: Detection confidence threshold (float between `0.0` and `1.0`). Defaults to `0.65`. Higher threshold results in fewer false positives; lower threshold is more sensitive.
*   `-f, --format <format>`: Output format: `text` (formatted summary), `json` (for scripting), or `csv` (comma-separated values). Defaults to `text`.
*   `-d, --templates <path>`: Directory where reference templates are cached. Defaults to a `./templates` folder inside the tool directory. If templates are missing on first execution, they will be downloaded automatically from Archive.org.
*   `-s, --split`: Enable snippet extraction to cut a review clip for each scream.
*   `--split-before <sec>`: Buffer time (in seconds) to capture before the scream (default: `3`).
*   `--split-after <sec>`: Buffer time (in seconds) to capture after the scream (default: `3`).
*   `--split-dir <path>`: Directory where clips are written (default: `./clips` in current folder).
*   `-h, --help`: Displays the help usage menu.


### Examples

**Scan a single file (default text output):**
```bash
node index.js my_movie.mp4
```

**Scan all MP4 files in a folder with a threshold of 0.70:**
```bash
node index.js "movies/*.mp4" --threshold 0.70
```

**Generate a CSV report of detections:**
```bash
node index.js -i "clips/*.mkv" -f csv > results.csv
```

**Pipe JSON output to query detections (using utilities like jq):**
```bash
node index.js "episodes/*.mp4" -f json | jq '.[] | select(.confidence > 0.85)'
```

**Extract 10-second review clips (4s before to 6s after) into a custom folder:**
```bash
node index.js my_movie.mp4 --split --split-before 4 --split-after 6 --split-dir ./review_clips
```


## Testing the Installation

To verify that the detector is working correctly on your machine without needing to find a movie containing the scream:

1. Run the script once with a dummy input to download the 6 reference template screams from Archive.org:
   ```bash
   node index.js --input non_existent.wav
   ```
2. Generate a test WAV file with Wilhelm Screams embedded at 3.0s and 7.4s:
   ```bash
   node generate_test.js
   ```
3. Run the detector on the generated test file:
   ```bash
   node index.js test_input.wav
   ```
   **Expected Output:**
   ```text
   Found 1 file(s) to process.
   [1/1] Processing: test_input.wav...
   File: test_input.wav
     - 00:00:03.008: Take 4 (95.8% Match)
     - 00:00:07.424: Take 5 (99.3% Match)
     (Found 2 matches)
   
   Processing complete!
   ```

---


## How It Works

1.  **Audio Stream Processing**: The tool spawns `ffmpeg -i <file> -f s16le -ac 1 -ar 8000 -` to extract mono 16-bit PCM at 8000 Hz. The audio is streamed directly into memory buffer chunks via stdout (no temporary files are created on disk).
2.  **Spectrogram Generation**: The audio buffer is segmented into frames of 512 samples with a 128-sample hop size (16ms time resolution). For each frame, a Hann window is applied, followed by a fast Radix-2 FFT to obtain the frequency spectrum.
3.  **Frequency Restrict**: Human vocal screams are most active between 150 Hz and 3500 Hz. The correlation is computed strictly over this frequency band (bins 10 to 224), which ignores low-frequency rumbles (wind, traffic) and high-frequency noise.
4.  **2D Normalized Cross-Correlation (NCC)**: The tool slides each of the 6 original Wilhelm Scream templates across the input audio spectrogram, calculating correlation coefficient values. An exact match gives `1.0`; background noise and voices give low values.
5.  **Non-Maximum Suppression (NMS)**: Detections are filtered and sorted. If multiple takes trigger matches at or around the same time, only the highest-confidence match within a 1.5-second window is returned.
