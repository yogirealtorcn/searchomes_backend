import mongoose from "mongoose";

const classificationSyncStateSchema = new mongoose.Schema(
  {
    jobName: {
      type: String,
      required: true,
      unique: true,
      default: "property-classification",
    },
    lastSuccessAt: { type: Date, default: null },
    lastAttemptAt: { type: Date, default: null },
    lastError: { type: String, default: "" },
    /** ModificationTimestamp checkpoint for incremental sync */
    checkpointTimestamp: { type: Date, default: null },
    checkpointListingKey: { type: String, default: "" },
    lastBatchSize: { type: Number, default: 0 },
    lastProcessedCount: { type: Number, default: 0 },
    totals: {
      processed: { type: Number, default: 0 },
      powerOfSale: { type: Number, default: 0 },
      estate: { type: Number, default: 0 },
    },
    isRunning: { type: Boolean, default: false },
    runningStartedAt: { type: Date, default: null },
    promptVersion: { type: String, default: "" },
    promptHash: { type: String, default: "" },
    model: { type: String, default: "" },
  },
  { timestamps: true }
);

const ClassificationSyncState =
  mongoose.models.ClassificationSyncState ||
  mongoose.model("ClassificationSyncState", classificationSyncStateSchema);

export default ClassificationSyncState;
