# RedisPoolManager

A robust Redis connection pool manager for Node.js applications, built on top of the `redis` package. This module provides efficient connection pooling, automatic health monitoring, and graceful shutdown capabilities.

## Features

- **Connection Pooling**: Maintains a pool of Redis connections with configurable min/max limits
- **Automatic Health Monitoring**: Regularly checks connection health and replaces unhealthy connections
- **Event-Driven Architecture**: Extends EventEmitter for real-time pool status updates
- **Graceful Shutdown**: Properly closes all connections when shutting down
- **Error Handling**: Comprehensive error handling with retry mechanisms
- **Statistics Tracking**: Built-in metrics for monitoring pool performance
- **Configurable Options**: Flexible configuration for different use cases

## Installation

This module is part of the Dev-Rooms server application. Ensure you have the `redis` package installed:

```bash
npm install redis
```

## Usage

### Basic Setup

```javascript
import RedisPoolManager from './redis-pool-manager.mjs';

const redisConfig = {
  host: 'localhost',
  port: 6379,
  password: 'your-password' // optional
};

const poolOptions = {
  maxConnections: 10,
  minConnections: 2,
  connectionTimeout: 30000,
  retryDelay: 1000,
  maxRetries: 5
};

const pool = new RedisPoolManager(redisConfig, poolOptions);

// Wait for pool to be ready
pool.on('ready', () => {
  console.log('Redis pool is ready!');
});

// Handle errors
pool.on('error', (error) => {
  console.error('Pool error:', error);
});
```

### Acquiring and Releasing Connections

```javascript
async function performRedisOperation() {
  let client;
  try {
    // Acquire a connection from the pool
    client = await pool.acquireConnection();
    
    // Use the client for Redis operations
    const result = await client.set('key', 'value');
    console.log('Set result:', result);
    
  } catch (error) {
    console.error('Redis operation failed:', error);
  } finally {
    // Always release the connection back to the pool
    if (client) {
      pool.releaseConnection(client);
    }
  }
}
```

### Health Checks

```javascript
// Manual health check
await pool.healthCheck();

// Get pool statistics
const stats = pool.getStats();
console.log('Pool stats:', stats);
```

### Graceful Shutdown

```javascript
// Shutdown the pool (usually on application exit)
process.on('SIGINT', async () => {
  await pool.shutdown();
  process.exit(0);
});
```

## Configuration Options

The `RedisPoolManager` constructor accepts two parameters:

### `config` (Object)
Redis client configuration options passed directly to `createClient()`. Common options include:
- `host`: Redis server hostname (default: 'localhost')
- `port`: Redis server port (default: 6379)
- `password`: Redis server password
- `username`: Redis server username
- `database`: Redis database number

### `options` (Object)
Pool-specific configuration options:

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `maxConnections` | number | 10 | Maximum number of connections in the pool |
| `minConnections` | number | 2 | Minimum number of connections to maintain |
| `connectionTimeout` | number | 30000 | Timeout in ms for acquiring connections |
| `retryDelay` | number | 1000 | Delay in ms between connection retries |
| `maxRetries` | number | 5 | Maximum number of connection retry attempts |

## Events

The pool emits the following events:

### `ready`
Emitted when the pool has been successfully initialized with the minimum number of connections.

```javascript
pool.on('ready', () => {
  console.log('Pool is ready for use');
});
```

### `error`
Emitted when a critical pool error occurs (e.g., failure to initialize).

```javascript
pool.on('error', (error) => {
  console.error('Pool initialization failed:', error);
});
```

## API Reference

### Constructor

```javascript
new RedisPoolManager(config, options)
```

Creates a new Redis connection pool manager.

### Methods

#### `acquireConnection()`
Acquires a connection from the pool.

**Returns:** Promise<RedisClient> - A Redis client instance

**Throws:** Error if pool is shutting down or timeout occurs

#### `releaseConnection(client)`
Releases a connection back to the pool.

**Parameters:**
- `client` (RedisClient): The client to release

#### `getStats()`
Returns current pool statistics.

**Returns:** Object with the following properties:
- `created`: Total connections created
- `destroyed`: Total connections destroyed
- `acquired`: Total connections acquired
- `released`: Total connections released
- `errors`: Total connection errors
- `available`: Currently available connections
- `busy`: Currently busy connections
- `total`: Total connections in pool

#### `healthCheck()`
Performs a health check on all available connections and removes unhealthy ones.

**Returns:** Promise<void>

#### `shutdown()`
Gracefully shuts down the connection pool, closing all connections.

**Returns:** Promise<void>

## Statistics

The pool tracks various metrics to help monitor performance:

```javascript
{
  created: 15,      // Total connections ever created
  destroyed: 3,     // Total connections destroyed
  acquired: 1250,   // Total acquire operations
  released: 1247,   // Total release operations
  errors: 2,        // Total connection errors
  available: 8,     // Currently available connections
  busy: 2,          // Currently in-use connections
  total: 10         // Total connections in pool
}
```

## Error Handling

The pool includes comprehensive error handling:

- **Connection Failures**: Automatic retry with exponential backoff
- **Unhealthy Connections**: Automatic removal and replacement
- **Pool Exhaustion**: Timeout handling when no connections are available
- **Shutdown State**: Prevents new acquisitions during shutdown

## Best Practices

1. **Always Release Connections**: Use try/finally blocks to ensure connections are released
2. **Handle Pool Events**: Listen for 'ready' and 'error' events
3. **Configure Appropriately**: Set min/max connections based on your application's needs
4. **Monitor Statistics**: Regularly check pool stats for performance insights
5. **Graceful Shutdown**: Always call `shutdown()` before application exit

## Dependencies

- `redis`: ^4.0.0 or compatible
- Node.js EventEmitter (built-in)

## License

This module is part of the Dev-Rooms project.