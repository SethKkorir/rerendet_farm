import 'dotenv/config';
import mongoose from 'mongoose';

const MONGO_URI = process.env.MONGO_URI || process.env.MONGODB_URI;

if (!MONGO_URI) {
  console.error('❌ MONGO_URI (or MONGODB_URI) is not defined in environment.');
  process.exit(1);
}

const removeOrdersTtlIndex = async () => {
  try {
    const conn = await mongoose.connect(MONGO_URI);
    console.log(`📡 Connected to MongoDB: ${conn.connection.host}`);

    const collection = conn.connection.collection('orders');
    let indexes = [];

    try {
      indexes = await collection.listIndexes().toArray();
    } catch (err) {
      if (err.codeName === 'NamespaceNotFound') {
        console.log('ℹ️ orders collection does not exist yet. Nothing to drop.');
        await mongoose.disconnect();
        process.exit(0);
      }
      throw err;
    }

    const ttlIndexes = indexes.filter((idx) => idx.expireAfterSeconds !== undefined);
    console.log(`🔍 Found ${ttlIndexes.length} TTL index(es) on orders collection.`);

    for (const idx of ttlIndexes) {
      await collection.dropIndex(idx.name);
      console.log(`✅ Dropped TTL index "${idx.name}" (key: ${JSON.stringify(idx.key)}, expireAfterSeconds: ${idx.expireAfterSeconds})`);
    }

    const unsetResult = await collection.updateMany(
      { expiresAt: { $exists: true } },
      { $unset: { expiresAt: '' } }
    );
    console.log(`🧹 Cleared expiresAt from ${unsetResult.modifiedCount} existing order(s).`);

    const remainingIndexes = await collection.listIndexes().toArray();
    const remainingTtlCount = remainingIndexes.filter((idx) => idx.expireAfterSeconds !== undefined).length;
    const totalOrders = await collection.countDocuments();
    const sampleOrder = await collection.findOne(
      {},
      { projection: { orderNumber: 1, paymentStatus: 1, orderStatus: 1, fulfillmentStatus: 1, expiresAt: 1, createdAt: 1 } }
    );

    console.log(`📊 Verification: remainingTtlIndexes=${remainingTtlCount}, totalOrders=${totalOrders}`);
    if (sampleOrder) {
      console.log('📄 Sample order:', JSON.stringify(sampleOrder));
    }

    await mongoose.disconnect();
    process.exit(0);
  } catch (err) {
    console.error('❌ Error removing orders TTL index:', err);
    try {
      await mongoose.disconnect();
    } catch (_) {}
    process.exit(1);
  }
};

removeOrdersTtlIndex();
