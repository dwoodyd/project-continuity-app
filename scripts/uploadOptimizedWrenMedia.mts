import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { storagePut } from "../server/storage";

const root = "/home/ubuntu/continuary-wren-optimized-2026-09-26";
const manifestPath = join(root, "manifest.json");

/**
 * The managed media CloudFront distribution serves root media keys correctly;
 * nested keys receive a signed URL but then return 403. Keep optimized app media
 * in the proven root-key shape used by the existing Wren registry.
 */
export const optimizedWrenKey = (sourceKey: string) =>
  `continuary-wren-mobile-${sourceKey.replace(/\.mp4$/i, "")}.mp4`;

async function main() {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    files: Array<{ sourceKey: string; optimizedBytes: number }>;
  };
  const uploads: Array<{ sourceKey: string; optimizedKey: string; optimizedBytes: number }> = [];

  for (const file of manifest.files) {
    const optimizedKey = optimizedWrenKey(file.sourceKey);
    const localName = `${file.sourceKey.replace(/\.mp4$/i, "")}-mobile.mp4`;
    const localPath = join(root, "output", localName);
    await storagePut(optimizedKey, await readFile(localPath), "video/mp4");
    uploads.push({ sourceKey: file.sourceKey, optimizedKey, optimizedBytes: file.optimizedBytes });
    console.log(`[Wren upload] ${file.sourceKey} → ${optimizedKey}`);
  }

  await writeFile(join(root, "root-key-upload-manifest.json"), `${JSON.stringify({ uploads }, null, 2)}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
