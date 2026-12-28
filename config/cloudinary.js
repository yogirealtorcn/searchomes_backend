import dotenv from "dotenv";
import { v2 as cloudinary } from "cloudinary";

dotenv.config();

function credentials() {
  return {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  };
}

export function isCloudinaryConfigured() {
  const { cloudName, apiKey, apiSecret } = credentials();
  return Boolean(cloudName && apiKey && apiSecret);
}

function ensureConfigured() {
  if (!isCloudinaryConfigured()) {
    throw new Error("Cloudinary is not configured");
  }
  const { cloudName, apiKey, apiSecret } = credentials();
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
  });
}

export function uploadImageBuffer(buffer, filename = "off-market") {
  ensureConfigured();

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "searchomes/off-market",
        resource_type: "image",
        public_id: `${Date.now()}-${String(filename)
          .replace(/[^a-zA-Z0-9._-]/g, "_")
          .slice(0, 40)}`,
      },
      (error, result) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(result);
      }
    );
    stream.end(buffer);
  });
}

export default cloudinary;
