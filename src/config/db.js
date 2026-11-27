const mongoose = require("mongoose");

async function connectDatabase() {
  try {
    const maxPoolSize = Number.parseInt(process.env.MONGODB_MAX_POOL_SIZE || "100", 10);
    const minPoolSize = Number.parseInt(process.env.MONGODB_MIN_POOL_SIZE || "5", 10);
    await mongoose.connect(process.env.MONGODB_URI, {
      maxPoolSize,
      minPoolSize,
      serverSelectionTimeoutMS: 10000
    });
    console.log("MongoDB connected successfully");
  } catch (error) {
    console.error("MongoDB connection failed:", error.message);
    process.exit(1);
  }
}

module.exports = connectDatabase;
