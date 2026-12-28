import crypto from "crypto";
import fs from "fs";

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file)
      .on("error", reject)
      .pipe(hash)
      .on("error", reject)
      .on("finish", () => resolve(hash.digest("hex")));
  });
}

export function sha256Text(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}
