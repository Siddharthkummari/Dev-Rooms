import { createClient } from "redis";
import EventEmitter from "events";

class RedisPoolManager extends EventEmitter {
  constructor(config, options = {}) {
    super();
    this.config = config;
    this.maxConnections = options.maxConnections || 10;
    this.minConnections = options.minConnections || 2;
    this.connectionTimeout = options.connectionTimeout || 30000;
    this.retryDelay = options.retryDelay || 1000;
    this.maxRetries = options.maxRetries || 5;
    
    this.availableConnections = new Set();
    this.busyConnections = new Set();
    this.connectionPromises = new Map();
    this.isShuttingDown = false;
    this.stats = {
      created: 0,
      destroyed: 0,
      acquired: 0,
      released: 0,
      errors: 0
    };
    
    this.initializePool();
  }

  async initializePool() {
    console.log(`🏊‍♂️ Initializing Redis connection pool (min: ${this.minConnections}, max: ${this.maxConnections})`);
    
    const initPromises = [];
    for (let i = 0; i < this.minConnections; i++) {
      initPromises.push(this.createConnection());
    }
    
    try {
      await Promise.all(initPromises);
      console.log(`✅ Redis pool initialized with ${this.availableConnections.size} connections`);
      this.emit('ready');
    } catch (error) {
      console.error("❌ Failed to initialize Redis pool:", error);
      this.emit('error', error);
    }
  }

  async createConnection() {
    const connectionId = `redis_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    try {
      const client = createClient({
        ...this.config,
        name: connectionId
      });

      // Enhanced error handling for each connection
      client.on('error', (error) => {
        console.error(`Redis connection ${connectionId} error:`, error);
        this.stats.errors++;
        this.handleConnectionError(client, error);
      });

      client.on('connect', () => {
        console.log(`🔗 Redis connection ${connectionId} established`);
      });

      client.on('ready', () => {
        console.log(`✅ Redis connection ${connectionId} ready`);
      });

      client.on('reconnecting', () => {
        console.log(`🔄 Redis connection ${connectionId} reconnecting...`);
      });

      client.on('end', () => {
        console.log(`📴 Redis connection ${connectionId} ended`);
        this.removeConnection(client);
      });

      await client.connect();
      
      client.connectionId = connectionId;
      client.lastUsed = Date.now();
      client.isHealthy = true;
      
      this.availableConnections.add(client);
      this.stats.created++;
      
      return client;
    } catch (error) {
      console.error(`Failed to create Redis connection ${connectionId}:`, error);
      throw error;
    }
  }

  async acquireConnection() {
    if (this.isShuttingDown) {
      throw new Error("Connection pool is shutting down");
    }

    this.stats.acquired++;

    // Try to get an available connection
    if (this.availableConnections.size > 0) {
      const client = this.availableConnections.values().next().value;
      this.availableConnections.delete(client);
      this.busyConnections.add(client);
      client.lastUsed = Date.now();
      return client;
    }

    // Create new connection if under limit
    if (this.getTotalConnections() < this.maxConnections) {
      try {
        const client = await this.createConnection();
        this.availableConnections.delete(client);
        this.busyConnections.add(client);
        return client;
      } catch (error) {
        throw new Error(`Failed to create new Redis connection: ${error.message}`);
      }
    }

    // Wait for a connection to become available
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Timeout waiting for Redis connection"));
      }, this.connectionTimeout);

      const checkForConnection = () => {
        if (this.availableConnections.size > 0) {
          clearTimeout(timeout);
          const client = this.availableConnections.values().next().value;
          this.availableConnections.delete(client);
          this.busyConnections.add(client);
          client.lastUsed = Date.now();
          resolve(client);
        } else {
          setTimeout(checkForConnection, 100);
        }
      };

      checkForConnection();
    });
  }

  releaseConnection(client) {
    if (!client || !client.connectionId) {
      return;
    }

    this.stats.released++;
    
    if (this.busyConnections.has(client)) {
      this.busyConnections.delete(client);
      
      if (client.isHealthy && client.isReady) {
        this.availableConnections.add(client);
      } else {
        // Connection is unhealthy, destroy it
        this.destroyConnection(client);
      }
    }
  }

  removeConnection(client) {
    this.availableConnections.delete(client);
    this.busyConnections.delete(client);
  }

  async destroyConnection(client) {
    if (!client) return;

    try {
      this.availableConnections.delete(client);
      this.busyConnections.delete(client);
      
      if (client.isOpen) {
        await client.quit();
      }
      
      this.stats.destroyed++;
      console.log(`Destroyed Redis connection ${client.connectionId}`);
    } catch (error) {
      console.error(`Error destroying Redis connection ${client.connectionId}:`, error);
    }
  }

  handleConnectionError(client, error) {
    client.isHealthy = false;
    
    // Move to available connections so it gets cleaned up
    if (this.busyConnections.has(client)) {
      this.busyConnections.delete(client);
    }
    
    // Don't add unhealthy connections back to available pool
    this.availableConnections.delete(client);
    
    // Create replacement connection if needed
    if (this.getTotalConnections() < this.minConnections) {
      this.createConnection().catch(err => {
        console.error("Failed to create replacement Redis connection:", err);
      });
    }
  }

  getTotalConnections() {
    return this.availableConnections.size + this.busyConnections.size;
  }

  getStats() {
    return {
      ...this.stats,
      available: this.availableConnections.size,
      busy: this.busyConnections.size,
      total: this.getTotalConnections()
    };
  }

  // Health check for all connections
  async healthCheck() {
    const promises = [];
    
    for (const client of this.availableConnections) {
      promises.push(
        client.ping().catch(error => {
          console.error(`Health check failed for ${client.connectionId}:`, error);
          client.isHealthy = false;
          return false;
        })
      );
    }
    
    await Promise.allSettled(promises);
    
    // Remove unhealthy connections
    for (const client of [...this.availableConnections]) {
      if (!client.isHealthy) {
        this.destroyConnection(client);
      }
    }
  }

  async shutdown() {
    console.log("Shutting down Redis connection pool...");
    this.isShuttingDown = true;
    
    const allConnections = [
      ...this.availableConnections,
      ...this.busyConnections
    ];
    
    const shutdownPromises = allConnections.map(client => 
      this.destroyConnection(client)
    );
    
    await Promise.allSettled(shutdownPromises);
    console.log("Redis connection pool shutdown complete");
  }
}

export default RedisPoolManager;