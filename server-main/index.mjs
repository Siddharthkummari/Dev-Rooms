import express from "express";
import http from "http";
import cors from "cors";
import { Server } from "socket.io";
import mongoose from "mongoose";
import { fileURLToPath } from "url";
import path, { dirname, join } from "path";
import dotenv from "dotenv";
import fs from "fs";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import { Clean_up } from "./Functions/Cleanup.js";
import chatRouter from "./routes/chatRouter.js";
import analyzeRouter from "./routes/analyzeRouter.js";
import handleSocketEvents from "./controllers/socketController.js";
import cookieParser from "cookie-parser";
import RedisPoolManager from "./redis-pool-manager.mjs";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const buildPath = join(__dirname, "public", "dist");

// Constants
const TIMEOUT_CONFIG = {
  socketTimeoutMS: 45000,
  connectTimeoutMS: 45000,
  serverSelectionTimeoutMS: 45000,
};

const CORS_CONFIG = {
  origin: ["http://localhost:3000"],
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Cookie"],
  credentials: true,
};

export default async (redisPool = null) => {
  const app = express();
  const server = http.createServer(app);

  // Create or use shared Redis pool for cluster scalability
  let sharedRedisPool = redisPool;
  if (!sharedRedisPool) {
    const redisConfig = {
      socket: {
        host: process.env.REDIS_HOST,
        port: process.env.REDIS_PORT,
        connectTimeout: 60000,
        lazyConnect: true,
        keepAlive: 30000,
        family: 4,
        noDelay: true,
      },
      password: process.env.REDIS_PASSWORD,
      retryDelayOnFailover: 100,
      enableAutoPipelining: true,
      maxRetriesPerRequest: 3,
      lazyConnect: true,
      commandTimeout: 5000,
      database: 0,
    };

    sharedRedisPool = new RedisPoolManager(redisConfig, {
      maxConnections: 8, // Limit connections per worker
      minConnections: 2,
      connectionTimeout: 30000,
    });

    // Wait for pool to be ready
    await new Promise((resolve, reject) => {
      sharedRedisPool.once('ready', resolve);
      sharedRedisPool.once('error', reject);
      setTimeout(() => reject(new Error('Redis pool initialization timeout')), 60000);
    });
  }

  // Get dedicated pub/sub clients from the pool
  const pubClient = await sharedRedisPool.acquireConnection();
  const subClient = await sharedRedisPool.acquireConnection();

  console.log(`🚀 Worker ${process.pid}: Acquired Redis connections from pool`);

  const io = new Server(server, {
    cors: {
      origin: CORS_CONFIG.origin,
      methods: ["*"],
    },
    pingTimeout: 60000,
    pingInterval: 25000,
  });

  // Set up Socket.IO Redis adapter for cluster communication
  io.adapter(createAdapter(pubClient, subClient));

  // Middleware setup
  app.use(cors(CORS_CONFIG));
  app.use(express.json());
  app.use(cookieParser());

  // MongoDB setup
  const connectToMongo = async () => {
    try {
      await mongoose.connect(process.env.MONGO_DB_URI, {
        ...TIMEOUT_CONFIG,
      });
      console.log("Successfully connected to MongoDB");
    } catch (error) {
      console.error("Failed to connect to MongoDB:", error);
      setTimeout(connectToMongo, 5000);
    }
  };

  await connectToMongo();

  // API Routes (MUST come before static file serving)
  app.use("/api", chatRouter);
  app.use("/analyze-api", analyzeRouter);

  // Serve static files from the build directory
  app.use(express.static(buildPath, {
    maxAge: '1d', // Cache static assets for 1 day
    etag: true,
    lastModified: true
  }));

  // Catch-all handler for SPA routing (MUST be last)
  app.get("*", (req, res) => {
    // Skip API routes - this check is redundant because API routes are already handled above
    // but kept for extra safety
    if (req.path.startsWith('/api') || req.path.startsWith('/analyze-api')) {
      return res.status(404).send('API endpoint not found');
    }

    const indexPath = path.join(buildPath, "index.html");
    
    // Check if index.html exists before serving
    if (!fs.existsSync(indexPath)) {
      console.error('index.html not found at path:', indexPath);
      return res.status(500).send('Application build not found');
    }
    
    res.sendFile(indexPath, {
      headers: {
        'Content-Type': 'text/html',
        'Cache-Control': 'no-cache, no-store, must-revalidate'
      }
    }, (err) => {
      if (err) {
        console.error('Error serving index.html:', err);
        res.status(500).send('Error loading application');
      }
    });
  });

  // Socket events - pass the Redis pool for connection reuse
  handleSocketEvents(io, sharedRedisPool);

  // Periodic cleanup
  setInterval(Clean_up, 15 * 60 * 1000);

  // Health monitoring for Redis pool
  setInterval(async () => {
    if (sharedRedisPool && !redisPool) { // Only if we own the pool
      await sharedRedisPool.healthCheck();
      const stats = sharedRedisPool.getStats();
      console.log(`📊 Redis Pool Stats - Available: ${stats.available}, Busy: ${stats.busy}, Total: ${stats.total}`);
    }
  }, 60000); // Every minute

  // Start server
  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Serving static files from: ${buildPath}`);
  });

  // Graceful shutdown with proper Redis pool cleanup
  const gracefulShutdown = async (signal) => {
    console.log(`${signal} received. Shutting down Worker ${process.pid} gracefully...`);
    
    server.close(() => console.log("HTTP server closed."));

    try {
      // Close MongoDB connection
      await mongoose.connection.close();
      console.log("MongoDB connection closed.");
      
      // Release Redis connections back to pool
      if (pubClient && sharedRedisPool) {
        sharedRedisPool.releaseConnection(pubClient);
      }
      if (subClient && sharedRedisPool) {
        sharedRedisPool.releaseConnection(subClient);
      }
      
      // Only shutdown the pool if we own it (not shared from cluster)
      if (sharedRedisPool && !redisPool) {
        await sharedRedisPool.shutdown();
      }
      
      console.log("Redis connections properly cleaned up.");
      process.exit(0);
    } catch (err) {
      console.error("Error during graceful shutdown:", err);
      process.exit(1);
    }
  };

  // Handle various shutdown signals
  ["SIGINT", "SIGTERM", "SIGQUIT"].forEach((signal) => {
    process.on(signal, () => gracefulShutdown(signal));
  });

  process.on("uncaughtException", (err) => {
    console.error("Uncaught Exception:", err);
    gracefulShutdown("Uncaught Exception");
  });

  process.on("unhandledRejection", (reason, promise) => {
    console.error("Unhandled Rejection at:", promise, "reason:", reason);
    gracefulShutdown("Unhandled Rejection");
  });
};