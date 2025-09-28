// Single process server - recommended for development to avoid Redis connection limits
import app from './index.mjs';

// Run the Express app in a single process
app();