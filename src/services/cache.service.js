const { createClient } = require("redis");

const CACHE_TTL_SECONDS = 30;
let client = null;

async function initializeCache() {
  if (!process.env.REDIS_URL) {
    console.warn("REDIS_URL is not set; Redis cache is disabled");
    return;
  }

  const redisClient = createClient({
    url: process.env.REDIS_URL,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy(retries) {
        if (retries > 5) return new Error("Redis reconnect attempts exceeded");
        return Math.min(retries * 250, 2000);
      }
    }
  });
  redisClient.on("error", (error) => {
    console.error("Redis cache error:", error.message);
  });

  try {
    await redisClient.connect();
    client = redisClient;
    console.log("Redis cache connected");
  } catch (error) {
    console.error("Redis cache connection failed; using MongoDB directly:", error.message);
    if (redisClient.isOpen) await redisClient.disconnect();
  }
}

async function getOrLoad(key, loader, ttlSeconds = CACHE_TTL_SECONDS) {
  if (client?.isReady) {
    try {
      const cached = await client.get(key);
      if (cached !== null) return JSON.parse(cached);
    } catch (error) {
      console.error("Redis cache read failed:", error.message);
    }
  }

  const value = await loader();
  if (client?.isReady) {
    try {
      await client.set(key, JSON.stringify(value), { EX: ttlSeconds });
    } catch (error) {
      console.error("Redis cache write failed:", error.message);
    }
  }
  return value;
}

async function deleteKeys(keys) {
  if (!client?.isReady || keys.length === 0) return;
  try {
    await client.del(keys);
  } catch (error) {
    console.error("Redis cache invalidation failed:", error.message);
  }
}

async function closeCache() {
  if (!client?.isOpen) return;
  await client.quit();
  client = null;
}

module.exports = { closeCache, deleteKeys, getOrLoad, initializeCache };
