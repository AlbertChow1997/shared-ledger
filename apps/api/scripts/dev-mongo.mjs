// Ephemeral single-node replica set on 127.0.0.1:27017 for local development
// when Docker is not available. Data is discarded on exit. Ctrl+C to stop.
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const port = Number(process.env.DEV_MONGO_PORT ?? 27017);
const rs = await MongoMemoryReplSet.create({
  replSet: { name: 'rs0', count: 1, storageEngine: 'wiredTiger' },
  instanceOpts: [{ port, ip: '127.0.0.1' }],
});
console.log(`MongoDB replica set ready: ${rs.getUri()}`);
console.log(`Set MONGODB_URI=mongodb://127.0.0.1:${port}/?replicaSet=rs0`);
const stop = async () => {
  await rs.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
