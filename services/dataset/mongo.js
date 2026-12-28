/**
 * Direct Mongo connection for dataset backup and import.
 * Does not use config/mongodb.js, so it does not run unrelated cleanup writes.
 */

import mongoose from "mongoose";

export async function withDatasetMongo(work) {
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set");
  await mongoose.connect(process.env.MONGO_URI, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 8000,
  });
  try {
    return await work(mongoose.connection.db);
  } finally {
    await mongoose.disconnect();
  }
}
