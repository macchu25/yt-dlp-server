const express = require("express");
const cors = require("cors");
const { exec } = require("child_process");
const fs = require("fs");
const path = require("path");

/* =========================
   CONFIG
========================= */
const HOST = "127.0.0.1";
const PORT = 3001;

/* =========================
   APP SETUP
========================= */
const app = express();
app.use(cors());
app.use(express.json());

/* =========================
   PATH SETUP
========================= */
const ROOT = __dirname;
const DOWNLOAD_DIR = path.join(ROOT, "downloads");
const MP4_DIR = path.join(DOWNLOAD_DIR, "mp4");
const MP3_DIR = path.join(DOWNLOAD_DIR, "mp3");
const FINAL_DIR = path.join(DOWNLOAD_DIR, "final");
const TIKTOK_DIR = path.join(FINAL_DIR, "tiktok");

const PUBLIC_DIR = path.join(ROOT, "public");
const BG_MUSIC = path.join(PUBLIC_DIR, "bgsong.mp3");

[MP4_DIR, MP3_DIR, FINAL_DIR, TIKTOK_DIR, PUBLIC_DIR].forEach(dir =>
  fs.mkdirSync(dir, { recursive: true })
);

/* =========================
   ROOT CHECK
========================= */
app.get("/", (req, res) => {
  res.json({
    status: "ok",
    endpoints: [
      "POST /download/mp4",
      "POST /download/mp3",
      "POST /merge",
      "POST /add-bg-music",
      "POST /split/tiktok",
      "GET  /file/:type/:name"
    ]
  });
});

/* =========================
   DOWNLOAD MP4
========================= */
app.post("/download/mp4", (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: "Missing url" });

  const output = path.join(MP4_DIR, "%(id)s.%(ext)s");

  const cmd =
    `yt-dlp --no-part --merge-output-format mp4 ` +
    `-f "bv*[height<=720]+ba/b[height<=720]" ` +
    `-o "${output}" "${url}"`;

  exec(cmd, { shell: true }, () => {
    const file = getLatestFile(MP4_DIR, ".mp4");
    if (!file) return res.status(500).json({ error: "MP4 not found" });

    res.json({
      status: "done",
      fileName: file,
      url: `http://${HOST}:${PORT}/file/mp4/${file}`
    });
  });
});

/* =========================
   DOWNLOAD MP3
========================= */
app.post("/download/mp3", (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: "Missing url" });

  const output = path.join(MP3_DIR, "%(id)s.mp3");

  const cmd =
    `yt-dlp --no-part -x --audio-format mp3 ` +
    `--audio-quality 128K -o "${output}" "${url}"`;

  exec(cmd, { shell: true }, () => {
    const file = getLatestFile(MP3_DIR, ".mp3");
    if (!file) return res.status(500).json({ error: "MP3 not found" });

    res.json({
      status: "done",
      fileName: file,
      url: `http://${HOST}:${PORT}/file/mp3/${file}`
    });
  });
});

/* =========================
   MERGE VIDEO + AUDIO
========================= */
app.post("/merge", (req, res) => {
  const { videoFile, audioFile } = req.body;

  if (!videoFile || !audioFile) {
    return res.status(400).json({ error: "Missing videoFile or audioFile" });
  }

  const videoPath = path.join(MP4_DIR, videoFile);
  const audioPath = path.join(MP3_DIR, audioFile);

  if (!fs.existsSync(videoPath) || !fs.existsSync(audioPath)) {
    return res.status(404).json({ error: "Video or audio not found" });
  }

  const outputName = `${path.parse(videoFile).name}_final.mp4`;
  const outputPath = path.join(FINAL_DIR, outputName);

  const cmd = `ffmpeg -y \
    -stream_loop -1 -i "${videoPath}" \
    -i "${audioPath}" \
    -map 0:v:0 \
    -map 1:a:0 \
    -c:v copy \
    -c:a aac \
    -shortest \
    "${outputPath}"`;

  exec(cmd, { shell: true }, err => {
    if (err || !fs.existsSync(outputPath)) {
      console.error(err);
      return res.status(500).json({ error: "Merge failed" });
    }

    res.json({
      status: "done",
      fileName: outputName,
      url: `http://${HOST}:${PORT}/file/final/${outputName}`
    });
  });
});

/* =========================
   ADD BACKGROUND MUSIC (LOOP)
========================= */
app.post("/add-bg-music", (req, res) => {
  const { finalFile } = req.body;
  if (!finalFile) return res.status(400).json({ error: "Missing finalFile" });

  const inputPath = path.join(FINAL_DIR, finalFile);
  if (!fs.existsSync(inputPath)) {
    return res.status(404).json({ error: "Final video not found" });
  }

  if (!fs.existsSync(BG_MUSIC)) {
    return res.status(500).json({ error: "bgsong.mp3 not found in public" });
  }

  const outName = `${path.parse(finalFile).name}_bg.mp4`;
  const outPath = path.join(FINAL_DIR, outName);

  const cmd = `ffmpeg -y \
    -i "${inputPath}" \
    -stream_loop -1 -i "${BG_MUSIC}" \
    -filter_complex "[1:a]volume=0.5[a1];[0:a][a1]amix=inputs=2:duration=shortest" \
    -c:v copy \
    -c:a aac \
    -shortest \
    "${outPath}"`;

  exec(cmd, { shell: true }, err => {
    if (err || !fs.existsSync(outPath)) {
      console.error(err);
      return res.status(500).json({ error: "Add background music failed" });
    }

    res.json({
      status: "done",
      fileName: outName,
      url: `http://${HOST}:${PORT}/file/final/${outName}`
    });
  });
});

/* =========================
   SPLIT VIDEO FOR TIKTOK
========================= */
app.post("/split/tiktok", (req, res) => {
  const { finalFile } = req.body;
  if (!finalFile) return res.status(400).json({ error: "Missing finalFile" });

  const inputPath = path.join(FINAL_DIR, finalFile);
  if (!fs.existsSync(inputPath)) {
    return res.status(404).json({ error: "Final video not found" });
  }

  const probeCmd =
    `ffprobe -v error -show_entries format=duration ` +
    `-of default=noprint_wrappers=1:nokey=1 "${inputPath}"`;

  exec(probeCmd, (err, stdout) => {
    const duration = Math.floor(parseFloat(stdout));
    const SEGMENT = 300;
    const MIN_LAST = 180;

    let totalSegments = Math.floor(duration / SEGMENT);
    if (duration % SEGMENT < MIN_LAST) totalSegments -= 1;

    const baseName = path.parse(finalFile).name;
    const tasks = [];

    for (let i = 0; i <= totalSegments; i++) {
      const start = i * SEGMENT;
      const outName = `${baseName}_tiktok_${i + 1}.mp4`;
      const outPath = path.join(TIKTOK_DIR, outName);

      tasks.push(
        `ffmpeg -y -ss ${start} -i "${inputPath}" -t ${SEGMENT} -c copy "${outPath}"`
      );
    }

    const run = (i = 0) => {
      if (i >= tasks.length) {
        return res.json({
          status: "done",
          total: tasks.length
        });
      }
      exec(tasks[i], () => run(i + 1));
    };

    run();
  });
});

/* =========================
   GET FILE
========================= */
app.get("/file/:type/:name", (req, res) => {
  let dir =
    req.params.type === "mp3" ? MP3_DIR :
    req.params.type === "final" ? FINAL_DIR :
    req.params.type === "tiktok" ? TIKTOK_DIR :
    MP4_DIR;

  const filePath = path.join(dir, req.params.name);
  if (!fs.existsSync(filePath)) return res.status(404).send("File not found");
  res.download(filePath);
});

/* =========================
   UTILS
========================= */
function getLatestFile(dir, ext) {
  const files = fs.readdirSync(dir)
    .filter(f => f.endsWith(ext))
    .sort((a, b) =>
      fs.statSync(path.join(dir, b)).mtime -
      fs.statSync(path.join(dir, a)).mtime
    );
  return files[0];
}

/* =========================
   START SERVER
========================= */
app.listen(PORT, "0.0.0.0", () => {
  console.log(`YT server running at http://${HOST}:${PORT}`);
});
