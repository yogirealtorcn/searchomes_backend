import fs from "fs";
import readline from "readline";

export async function* readJsonl(file) {
  const input = fs.createReadStream(file);
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  let lineNo = 0;
  try {
    for await (const line of lines) {
      lineNo += 1;
      if (!line.trim()) continue;
      try {
        yield { lineNo, value: JSON.parse(line) };
      } catch {
        yield { lineNo, error: true };
      }
    }
  } finally {
    lines.close();
  }
}

/**
 * Keep the last copy of each ListingKey. Returns the number of dropped duplicates.
 */
export async function compactJsonl(file) {
  const lastOffset = new Map();
  await scanLineOffsets(file, (key, offset) => {
    if (key) lastOffset.set(key, offset);
  });
  const keep = new Set(lastOffset.values());
  const temp = `${file}.compact`;
  const output = fs.createWriteStream(temp, { mode: 0o600 });
  let written = 0;
  let seen = 0;
  await scanLineOffsets(file, (_key, offset, line) => {
    seen += 1;
    if (keep.has(offset)) {
      output.write(`${line}\n`);
      written += 1;
    }
  });
  await new Promise((resolve, reject) => {
    output.end((error) => (error ? reject(error) : resolve()));
  });
  await fs.promises.rename(temp, file);
  try {
    await fs.promises.chmod(file, 0o600);
  } catch {
    // mode is best-effort
  }
  return { records: written, dropped: seen - written };
}

async function scanLineOffsets(file, visit) {
  const stream = fs.createReadStream(file);
  let leftover = Buffer.alloc(0);
  let offset = 0;
  for await (const chunk of stream) {
    const buf = leftover.length ? Buffer.concat([leftover, chunk]) : chunk;
    let start = 0;
    for (let index = 0; index < buf.length; index += 1) {
      if (buf[index] !== 10) continue;
      const absolute = offset + start;
      const line = buf.subarray(start, index).toString("utf8").replace(/\r$/, "");
      if (line) {
        let key = "";
        try {
          key = JSON.parse(line).ListingKey || "";
        } catch {
          key = "";
        }
        await visit(key, absolute, line);
      }
      start = index + 1;
    }
    offset += start;
    leftover = buf.subarray(start);
  }
  if (leftover.length) {
    const line = leftover.toString("utf8").replace(/\r$/, "");
    if (line) {
      let key = "";
      try {
        key = JSON.parse(line).ListingKey || "";
      } catch {
        key = "";
      }
      await visit(key, offset, line);
    }
  }
}

export async function lastJsonlRecord(file) {
  if (!fs.existsSync(file)) return null;
  let last = null;
  for await (const row of readJsonl(file)) {
    if (row.value?.ListingKey) last = row.value;
  }
  return last;
}
