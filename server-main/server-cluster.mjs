
import os from 'os';
import cluster from 'cluster';
import app from './index.mjs';
import RedisPoolManager from './redis-pool-manager.mjs';
import dotenv from 'dotenv';

dotenv.config();

const numCPUs = os.cpus().length;
const MAX_WORKERS = process.env.MAX_WORKERS ? parseInt(process.env.MAX_WORKERS) : Math.min(numCPUs, 4);

// Global Redis pool shared across all workers
let globalRedisPool;

if (cluster.isPrimary) {
	console.log(`🚀 Master ${process.pid} is running`);
	console.log(`📊 System Info: ${numCPUs} CPUs detected, spawning ${MAX_WORKERS} workers`);
	
	// Initialize shared Redis pool for enterprise scalability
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

	// Create enterprise-grade Redis connection pool
	globalRedisPool = new RedisPoolManager(redisConfig, {
		maxConnections: MAX_WORKERS * 4, // 4 connections per worker (2 for Socket.IO + 2 for app logic)
		minConnections: MAX_WORKERS * 2, // Minimum 2 per worker
		connectionTimeout: 30000,
	});

	// Wait for Redis pool initialization
	globalRedisPool.once('ready', () => {
		console.log('✅ Enterprise Redis Pool initialized successfully');
		
		// Spawn worker processes after Redis is ready
		for (let i = 0; i < MAX_WORKERS; i++) {
			const worker = cluster.fork();
			console.log(`🔧 Spawned worker ${worker.process.pid} (${i + 1}/${MAX_WORKERS})`);
		}
	});

	globalRedisPool.once('error', (error) => {
		console.error('❌ Failed to initialize Redis pool:', error);
		process.exit(1);
	});

	// Production-ready cluster management
	cluster.on("exit", (worker, code, signal) => {
		console.log(`💀 Worker ${worker.process.pid} died with code ${code} and signal ${signal}`);
		
		// Auto-restart failed workers for high availability
		if (!worker.exitedAfterDisconnect) {
			console.log('🔄 Restarting worker...');
			const newWorker = cluster.fork();
			console.log(`🆕 New worker ${newWorker.process.pid} spawned`);
		}
	});

	// Graceful shutdown handling for enterprise deployment
	const shutdown = async (signal) => {
		console.log(`📢 Master received ${signal}. Initiating graceful shutdown...`);
		
		// Disconnect all workers gracefully
		for (const id in cluster.workers) {
			cluster.workers[id].disconnect();
		}
		
		// Wait for workers to exit
		await new Promise((resolve) => {
			const checkWorkers = () => {
				if (Object.keys(cluster.workers).length === 0) {
					resolve();
				} else {
					setTimeout(checkWorkers, 100);
				}
			};
			checkWorkers();
		});

		// Shutdown shared Redis pool
		if (globalRedisPool) {
			await globalRedisPool.shutdown();
		}

		console.log('✅ Graceful shutdown complete');
		process.exit(0);
	};

	// Enterprise-grade signal handling
	['SIGTERM', 'SIGINT', 'SIGQUIT'].forEach(signal => {
		process.on(signal, () => shutdown(signal));
	});

	// Monitor cluster health and performance
	setInterval(() => {
		const workers = Object.keys(cluster.workers).length;
		const stats = globalRedisPool ? globalRedisPool.getStats() : null;
		
		console.log(`📈 Cluster Health: ${workers}/${MAX_WORKERS} workers active`);
		if (stats) {
			console.log(`📊 Redis Pool: ${stats.available} available, ${stats.busy} busy, ${stats.total} total connections`);
		}
	}, 60000); // Every minute

} else {
	// Worker process - demonstrates horizontal scalability
	console.log(`👷 Worker ${process.pid} starting...`);
	
	// Pass the shared Redis pool to the worker
	app(globalRedisPool).then(() => {
		console.log(`✅ Worker ${process.pid} ready for requests`);
	}).catch(error => {
		console.error(`❌ Worker ${process.pid} failed to start:`, error);
		process.exit(1);
	});

	// Worker-level graceful shutdown
	process.on('disconnect', () => {
		console.log(`📴 Worker ${process.pid} disconnecting...`);
		// The app's graceful shutdown will handle cleanup
		process.exit(0);
	});
}
