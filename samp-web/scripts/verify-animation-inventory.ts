/**
 * Read-only inventory check for the non-PED animation-library policy (slice 0).
 *
 * Reads the asset manifest (and, when present, `anim/anim.img` and `anim/ped.ifp` of the local
 * install) and never writes anything. Fails (exit 1) when
 *   - an allowlisted stem (starter or opt-in) is not a manifest key `<lib>.ifp`,
 *   - a stem is both allowed and denied, or listed twice,
 *   - a policy list contains PED or a charset-invalid stem,
 *   - the archive's library names are not exactly the policy stems,
 *   - a printed count differs from the design (section 1c).
 *
 *   node --import tsx scripts/verify-animation-inventory.ts [--manifest <path>] [--anim-img <path>] [--ped-ifp <path>]
 *
 * Defaults resolve from this file: ../../opensa-main/static/games/original-extend-0.2.0/manifest.json,
 * ../../GTA San Andreas/anim/anim.img and ../../GTA San Andreas/anim/ped.ifp. Clip counts are
 * skipped (and reported as such) when the matching game file does not exist.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ANIMATION_LIBRARY_NAME_PATTERN,
  ANIMATION_LIBRARY_POLICY,
} from "../../opensa-main/packages/game/src/plugins/mp/animation-library-policy.ts";

type ManifestEntry = { readonly bytes: number; readonly size: number };
type Totals = {
  readonly bytes: number;
  readonly clips: number | null;
  readonly libraries: number;
  readonly size: number;
};

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const SECTOR = 2048;
const IFP_COUNT_OFFSET = 32;

/** Design README section 1c, verbatim. */
const EXPECTED: Readonly<
  Record<"adult" | "animImg" | "ped" | "starter", Totals>
> = {
  adult: { bytes: 759_531, clips: 95, libraries: 8, size: 0 },
  animImg: { bytes: 5_728_358, clips: 1577, libraries: 133, size: 10_936_320 },
  ped: { bytes: 727_362, clips: 294, libraries: 1, size: 1_433_248 },
  starter: { bytes: 1_904_133, clips: 500, libraries: 36, size: 3_553_280 },
};

function argValue(flag: string, fallback: string): string {
  const index = process.argv.indexOf(flag);

  return index >= 0 && process.argv[index + 1]
    ? resolve(process.argv[index + 1])
    : fallback;
}

const manifestPath = argValue(
  "--manifest",
  resolve(ROOT, "opensa-main/static/games/original-extend-0.2.0/manifest.json"),
);
const animImgPath = argValue(
  "--anim-img",
  resolve(ROOT, "GTA San Andreas/anim/anim.img"),
);
const pedIfpPath = argValue(
  "--ped-ifp",
  resolve(ROOT, "GTA San Andreas/anim/ped.ifp"),
);

const failures: string[] = [];
const fail = (message: string): void => {
  failures.push(message);
};

function readManifestEntries(): ReadonlyMap<string, ManifestEntry> {
  const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  const entries = (parsed as { entries?: Record<string, ManifestEntry> })
    .entries;
  if (!entries || typeof entries !== "object") {
    throw new Error(`manifest has no "entries" object: ${manifestPath}`);
  }

  return new Map(Object.entries(entries));
}

/** VER2 directory -> lower-case stem -> `.ifp` bytes. Read only; the archive is never modified. */
function readAnimImg(path: string): ReadonlyMap<string, Buffer> {
  const file = readFileSync(path);
  if (file.toString("latin1", 0, 4) !== "VER2") {
    throw new Error(`not a VER2 archive: ${path}`);
  }

  const count = file.readUInt32LE(4);
  const libraries = new Map<string, Buffer>();
  for (let i = 0; i < count; i += 1) {
    const at = 8 + i * 32;
    const offset = file.readUInt32LE(at) * SECTOR;
    const sectors = file.readUInt16LE(at + 4) || file.readUInt16LE(at + 6);
    const name = file.toString("latin1", at + 8, at + 32).replace(/\0.*$/s, "");
    libraries.set(
      name.toLowerCase().replace(/\.ifp$/, ""),
      file.subarray(offset, offset + sectors * SECTOR),
    );
  }

  return libraries;
}

/** ANP3 header: magic, size, 24-byte name, animation count. */
function clipCountOf(ifp: Buffer, label: string): number {
  if (ifp.toString("latin1", 0, 4) !== "ANP3") {
    throw new Error(`${label}: not an ANP3 file`);
  }

  return ifp.readInt32LE(IFP_COUNT_OFFSET);
}

function totalsOf(
  stems: readonly string[],
  manifest: ReadonlyMap<string, ManifestEntry>,
  clipsByStem: ReadonlyMap<string, number> | null,
): Totals {
  let bytes = 0;
  let size = 0;
  let clips: number | null = clipsByStem ? 0 : null;
  for (const stem of stems) {
    const entry = manifest.get(`${stem}.ifp`);
    bytes += entry?.bytes ?? 0;
    size += entry?.size ?? 0;
    if (clipsByStem && clips !== null) {
      clips += clipsByStem.get(stem) ?? 0;
    }
  }

  return { bytes, clips, libraries: stems.length, size };
}

function report(
  label: string,
  actual: Totals,
  expected: Totals,
  checkSize: boolean,
): void {
  const parts: string[] = [`libraries=${actual.libraries}`];
  parts.push(`clips=${actual.clips ?? "n/a (game file missing)"}`);
  parts.push(`manifest_bytes=${actual.bytes}`);
  if (checkSize) {
    parts.push(`manifest_size=${actual.size}`);
  }
  console.log(`${label.padEnd(22)} ${parts.join("  ")}`);

  const compare = (name: string, got: number | null, want: number): void => {
    if (got !== null && got !== want) {
      fail(`${label}: ${name} ${got} != design ${want}`);
    }
  };
  compare("libraries", actual.libraries, expected.libraries);
  compare("clips", actual.clips, expected.clips ?? 0);
  compare("manifest bytes", actual.bytes, expected.bytes);
  if (checkSize) {
    compare("manifest size", actual.size, expected.size);
  }
}

function main(): void {
  const { starter, optIn, denied } = ANIMATION_LIBRARY_POLICY;
  const optInStems = Object.values(optIn).flatMap((stems) => [...stems]);
  const allowed = [...starter, ...optInStems];
  const everyStem: readonly string[] = [...allowed, ...denied];

  console.log(`manifest: ${manifestPath}`);
  const manifest = readManifestEntries();

  // Policy self-consistency.
  const deniedSet = new Set<string>(denied);
  for (const stem of allowed) {
    if (deniedSet.has(stem)) {
      fail(`stem is both allowed and denied: ${stem}`);
    }
  }
  everyStem.forEach((stem, index) => {
    if (everyStem.indexOf(stem) !== index) {
      fail(`stem listed more than once: ${stem}`);
    }
    if (
      stem === "ped" ||
      !ANIMATION_LIBRARY_NAME_PATTERN.test(stem) ||
      stem !== stem.toLowerCase()
    ) {
      fail(`invalid policy stem: ${JSON.stringify(stem)}`);
    }
  });

  // Manifest membership: allowlisted stems are required, denied ones are expected.
  for (const stem of allowed) {
    if (!manifest.has(`${stem}.ifp`)) {
      fail(`allowlisted stem is not a manifest key: ${stem}.ifp`);
    }
  }
  for (const stem of denied) {
    if (!manifest.has(`${stem}.ifp`)) {
      console.log(
        `note: denied stem has no manifest key (nothing to gate): ${stem}.ifp`,
      );
    }
  }

  // Optional game files: clip counts and archive coverage.
  let clipsByStem: Map<string, number> | null = null;
  if (existsSync(animImgPath)) {
    console.log(`anim.img: ${animImgPath}`);
    const archive = readAnimImg(animImgPath);
    clipsByStem = new Map(
      [...archive].map(([stem, bytes]) => [
        stem,
        clipCountOf(bytes, `${stem}.ifp`),
      ]),
    );
    const policy = new Set<string>(everyStem);
    for (const stem of archive.keys()) {
      if (!policy.has(stem)) {
        fail(`anim.img library not classified by the policy: ${stem}`);
      }
    }
    for (const stem of policy) {
      if (!archive.has(stem)) {
        fail(`policy stem not in anim.img: ${stem}`);
      }
    }
  } else {
    console.log(`anim.img not found, clip counts skipped: ${animImgPath}`);
  }

  let pedClipCount: number | null = null;
  if (existsSync(pedIfpPath)) {
    pedClipCount = clipCountOf(readFileSync(pedIfpPath), "ped.ifp");
  } else {
    console.log(`ped.ifp not found, clip count skipped: ${pedIfpPath}`);
  }

  console.log("");
  report(
    "anim.img total",
    totalsOf(everyStem, manifest, clipsByStem),
    EXPECTED.animImg,
    true,
  );
  report(
    "starter allowlist",
    totalsOf(starter, manifest, clipsByStem),
    EXPECTED.starter,
    true,
  );
  report(
    "adult set (denied)",
    totalsOf(
      denied.filter((stem) => stem !== "paulnmac"),
      manifest,
      clipsByStem,
    ),
    EXPECTED.adult,
    false,
  );
  const pedEntry = manifest.get("anim/ped.ifp");
  console.log(
    `${"ped.ifp".padEnd(22)} libraries=1  clips=${pedClipCount ?? "n/a (game file missing)"}  manifest_bytes=${pedEntry?.bytes}  manifest_size=${pedEntry?.size}`,
  );
  if (
    pedEntry?.bytes !== EXPECTED.ped.bytes ||
    pedEntry.size !== EXPECTED.ped.size
  ) {
    fail(
      `ped.ifp manifest bytes/size ${pedEntry?.bytes}/${pedEntry?.size} != design ${EXPECTED.ped.bytes}/${EXPECTED.ped.size}`,
    );
  }
  if (pedClipCount !== null && pedClipCount !== EXPECTED.ped.clips) {
    fail(`ped.ifp clips ${pedClipCount} != design ${EXPECTED.ped.clips}`);
  }

  console.log(
    `\npolicy: starter=${starter.length} optIn=${optInStems.length} (${Object.entries(
      optIn,
    )
      .map(([tier, stems]) => `${tier}=${stems.length}`)
      .join(" ")}) denied=${denied.length}`,
  );

  if (failures.length > 0) {
    console.log(`\nFAIL (${failures.length})`);
    for (const message of failures) {
      console.log(`  - ${message}`);
    }
    process.exit(1);
  }
  console.log("\nOK: all checks passed");
}

main();
