import mongoose from "mongoose";
import dotenv from "dotenv";

dotenv.config();

const connectdb = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });

    console.log(`MongoDB Connected: ${conn.connection.host}`);

    // Optional cleanup: stop using browserIds[] (single browserId only)
    try {
      const unset = await conn.connection.db.collection("users").updateMany(
        { browserIds: { $exists: true } },
        { $unset: { browserIds: "" } }
      );
      if (unset.modifiedCount) {
        console.log(`Removed browserIds from ${unset.modifiedCount} users`);
      }
    } catch (err) {
      console.warn("browserIds cleanup:", err.message);
    }

    // Handle connection errors after initial connection
    mongoose.connection.on("error", (err) => {
      console.error("MongoDB connection error:", err);
    });

    mongoose.connection.on("disconnected", () => {
      console.log("MongoDB disconnected");
    });

    return conn;
  } catch (error) {
    console.error(`MongoDB Connection Error: ${error.message}`);
    process.exit(1);
  }
};

export default connectdb;
