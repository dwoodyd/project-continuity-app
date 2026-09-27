import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { storagePut } from "../server/storage";
import { ENV } from "../server/_core/env";

/**
 * Active Wren sources only.  This deliberately excludes retired/unverified clips.
 * Outputs are additive storage keys; source assets are never overwritten.
 */
export const ACTIVE_WREN_MEDIA = [
  "continuary-wren-letter-h264_2b65a882.mp4",
  "wren-lookingup_f1735040.mp4",
  "wren-reading_bd6af9a6.mp4",
  "wren-weaving_b532984b.mp4",
  "wren_barrel_roll_d4e1a2ad.mp4",
  "wren_cartwheels_feefa3ef.mp4",
  "wren_closes_eyes_ce01aa87_b860edba.mp4",
  "wren_drops_and_hovers_fe4c3cf4_f586589a.mp4",
  "wren_flies_hug_af727f9c_5f7efdf8.mp4",
  "wren_glowing_hovers_6ea04f47.mp4",
  "wren_hovering_archway_b1c86b40.mp4",
  "wren_hovers_journal_ef4ca92d.mp4",
  "wren_hovers_thread_29c4964a.mp4",
  "wren_inflates_37c3a62a.mp4",
  "wren_luminous_floats_fdfcf0c1.mp4",
  "wren_morphs_heart_9c861404.mp4",
  "wren_perched_doc_463f72f2_f5b7f8af.mp4",
  "wren_pops_head_1568d1e1.mp4",
  "wren_rockets_bf178e85.mp4",
  "wren_stretches_wing_ab0268ad.mp4",
  "wren_swoops_trail_20cb647c.mp4",
  "wren_taps_glass_69da4407.mp4",
  "wren_winks_ripple_44f66820_e99c470c.mp4",
] as const;

export const optimizedWrenKey = (sourceKey: string) =>
  `continuary-wren-mobile-${sourceKey.replace(/\.mp4$/i, "")}.mp4`;

const root = "/home/ubuntu/continuary-wren-optimized-2026-09-26";
const sourceDir = join(root, "source");
const outputDir = join(root, "output");
const manifestPath = join(root, "manifest.json");

async function downloadStorageObject(key: string, outputPath: string) {
  if (!ENV.forgeApiUrl || !ENV.forgeApiKey) {
    throw new Error("Storage proxy credentials are unavailable");
  }
  // Match the app's direct `/api/media/*` server contract. `downloadUrl` is a
  // legacy public-download helper and returns 403 for these managed media keys.
  const presignUrl = new URL(
    "v1/storage/presign/get",
    `${ENV.forgeApiUrl.replace(/\/+$/, "")}/`,
  );
  presignUrl.searchParams.set("path", key);
  const presign = await fetch(presignUrl, {
    headers: { Authorization: `Bearer ${ENV.forgeApiKey}` },
  });
  if (!presign.ok) {
    throw new Error(`Could not presign ${key}: ${presign.status}`);
  }
  const { url } = await presign.json() as { url?: string };
  if (!url) throw new Error(`Storage returned no signed URL for ${key}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${key}: ${response.status}`);
  await writeFile(outputPath, Buffer.from(await response.arrayBuffer()));
}

function encode(inputPath: string, outputPath: string) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i", inputPath,
      // 640px preserves the full-screen mobile composition while cutting 1080p pixels by ~72%.
      "-vf", "scale='min(640,iw)':-2:flags=lanczos,fps=24",
      // Wren clips are silent visual loops; stripping audio reduces payload and avoids unnecessary decode work.
      "-an",
      "-c:v", "libx264",
      "-profile:v", "main",
      "-level", "3.1",
      "-pix_fmt", "yuv420p",
      "-preset", "slow",
      "-b:v", "450k",
      "-maxrate", "520k",
      "-bufsize", "1040k",
      // Place MP4 metadata first so range-capable browsers can start playback early.
      "-movflags", "+faststart",
      outputPath,
    ],
    { stdio: "inherit" },
  );
}

async function main() {
  await mkdir(sourceDir, { recursive: true });
  await mkdir(outputDir, { recursive: true });
  const results: Array<{ sourceKey: string; optimizedKey: string; sourceBytes: number; optimizedBytes: number }> = [];

  for (const sourceKey of ACTIVE_WREN_MEDIA) {
    const filename = basename(sourceKey);
    const sourcePath = join(sourceDir, filename);
    const optimizedPath = join(outputDir, `${filename.replace(/\.mp4$/i, "")}-mobile.mp4`);

    await downloadStorageObject(sourceKey, sourcePath);
    encode(sourcePath, optimizedPath);

    const sourceBytes = (await stat(sourcePath)).size;
    const optimizedBytes = (await stat(optimizedPath)).size;
    const optimizedKey = optimizedWrenKey(sourceKey);
    await storagePut(optimizedKey, await readFile(optimizedPath), "video/mp4");

    results.push({ sourceKey, optimizedKey, sourceBytes, optimizedBytes });
    console.log(`[Wren optimize] ${sourceKey}: ${sourceBytes} → ${optimizedBytes} bytes`);
  }

  const summary = {
    createdAt: new Date().toISOString(),
    codec: "H.264 Main / yuv420p",
    video: "640px max width, 24fps, 450k target bitrate, 520k maxrate",
    audio: "removed",
    faststart: true,
    sourceBytes: results.reduce((total, item) => total + item.sourceBytes, 0),
    optimizedBytes: results.reduce((total, item) => total + item.optimizedBytes, 0),
    files: results,
  };
  await writeFile(manifestPath, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(async (error) => {
  console.error(error);
  await rm(root, { recursive: false, force: false }).catch(() => undefined);
  process.exitCode = 1;
});
