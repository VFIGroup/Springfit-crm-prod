import mongoose from 'mongoose';
import { config } from './env.js';
import { logger } from './logger.js';

// Drop filter fields that aren't in the schema instead of passing them to MongoDB.
mongoose.set('strictQuery', true);

mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));
mongoose.connection.on('error', (error) => logger.error({ err: error }, 'MongoDB connection error'));

export async function connectDatabase(uri = config.mongo.uri) {
  await mongoose.connect(uri, {
    maxPoolSize: config.mongo.maxPoolSize,
    serverSelectionTimeoutMS: 10_000,
  });
  logger.info('MongoDB connected');
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
  logger.info('MongoDB connection closed');
}

export function isDatabaseConnected() {
  return mongoose.connection.readyState === mongoose.ConnectionStates.connected;
}
